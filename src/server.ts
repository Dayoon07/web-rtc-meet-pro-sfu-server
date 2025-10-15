import express from 'express';
import http from 'http';
import { Server as SocketServer } from 'socket.io';
import * as mediasoup from "mediasoup";
import { Worker, Router } from 'mediasoup/node/lib/types';
import cors from 'cors';
import { config } from './config';
import { Room } from './Room';
import rateLimit from 'express-rate-limit';

const app = express();
app.use(cors());
app.use(express.json());

const server = http.createServer(app);
const io = new SocketServer(server, {
  cors: {
    origin: process.env.ALLOWED_ORIGINS?.split(',') || ['http://localhost:3000'],
    methods: ['GET', 'POST'],
    credentials: true,
  },
});

const workers: Worker[] = [];
const rooms: Map<string, Room> = new Map();
let nextWorkerIdx = 0;
const MAX_PEERS_PER_ROOM = 50;

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15분
  max: 100, // 최대 100 요청
});

app.use('/api', limiter);

async function initializeWorkers() {
  for (let i = 0; i < config.mediasoup.numWorkers; i++) {
    const worker = await mediasoup.createWorker({
      logLevel: config.mediasoup.worker.logLevel,
      logTags: config.mediasoup.worker.logTags as mediasoup.types.WorkerLogTag[],
      rtcMinPort: config.mediasoup.worker.rtcMinPort,
      rtcMaxPort: config.mediasoup.worker.rtcMaxPort,
    });

    worker.on('died', () => {
      console.error('mediasoup worker died');
      setTimeout(() => process.exit(1), 2000);
    });

    workers.push(worker);
  }
  console.log(`✓ ${workers.length} mediasoup workers initialized`);
}

function getNextWorker(): Worker {
  const worker = workers[nextWorkerIdx];
  nextWorkerIdx = (nextWorkerIdx + 1) % workers.length;
  return worker;
}

async function getOrCreateRoom(roomId: string, title: string): Promise<Room> {
  if (rooms.has(roomId)) {
    return rooms.get(roomId)!;
  }

  const worker = getNextWorker();
  const router = await worker.createRouter({
    mediaCodecs: config.mediasoup.router.mediaCodecs,
  });

  const room = new Room(roomId, title, router);
  rooms.set(roomId, room);
  console.log(`✓ Room created: ${roomId}`);
  return room;
}

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    rooms: rooms.size,
    workers: workers.length,
    uptime: process.uptime(),
  });
});

app.get('/', (req, res) => {
  res.send('WebRTC SFU Server is running');
});

// 메트릭 엔드포인트 추가
app.get('/metrics', (req, res) => {
  const metrics = {
    rooms: rooms.size,
    totalPeers: Array.from(rooms.values()).reduce((sum, room) => sum + room.peers.size, 0),
    workers: workers.length,
    uptime: process.uptime(),
    memory: process.memoryUsage(),
  };
  res.json(metrics);
});

io.on('connection', (socket) => {
  console.log(`Client connected: ${socket.id}`);
  
  let currentRoom: Room | null = null;
  let peerId = socket.id;

  socket.on('join-room', async ({ roomId, nickname, roomTitle }, callback) => {
    try {
      const room = await getOrCreateRoom(roomId, roomTitle || roomId);
      
      if (room.peers.size >= MAX_PEERS_PER_ROOM) {
        callback({ success: false, error: 'Room is full' });
        return;
      }

      currentRoom = room;
      
      socket.join(roomId);
      const peer = room.addPeer(peerId, nickname);

      const rtpCapabilities = room.router.rtpCapabilities;

      socket.to(roomId).emit('peer-joined', { peerId, nickname });

      callback({
        success: true,
        rtpCapabilities,
        peers: room.getPeerList().filter(p => p.id !== peerId),
      });

      console.log(`✓ ${nickname} joined room ${roomId}`);
    } catch (error) {
      console.error('join-room error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('create-transport', async ({ roomId, direction }, callback) => {
    try {
      if (!currentRoom) throw new Error('Not in a room');

      const transport = await currentRoom.router.createWebRtcTransport({
        ...config.mediasoup.webRtcTransport,
        enableUdp: true,
        enableTcp: true,
        preferUdp: true,
      });

      const peer = currentRoom.getPeer(peerId);
      if (peer) {
        peer.transports.set(transport.id, transport);
      }

      callback({
        success: true,
        id: transport.id,
        iceParameters: transport.iceParameters,
        iceCandidates: transport.iceCandidates,
        dtlsParameters: transport.dtlsParameters,
      });
    } catch (error) {
      console.error('create-transport error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('connect-transport', async ({ transportId, dtlsParameters }, callback) => {
    try {
      if (!currentRoom) throw new Error('Not in a room');

      const peer = currentRoom.getPeer(peerId);
      const transport = peer?.transports.get(transportId);

      if (!transport) throw new Error('Transport not found');

      await transport.connect({ dtlsParameters });
      callback({ success: true });
    } catch (error) {
      console.error('connect-transport error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('produce', async ({ transportId, kind, rtpParameters, appData }, callback) => {
    try {
      if (!currentRoom) throw new Error('Not in a room');

      const peer = currentRoom.getPeer(peerId);
      const transport = peer?.transports.get(transportId);

      if (!transport) throw new Error('Transport not found');

      const producer = await transport.produce({ kind, rtpParameters, appData });

      if (peer) {
        peer.producers.set(producer.id, producer);
      }

      socket.to(currentRoom.id).emit('new-producer', {
        peerId,
        producerId: producer.id,
        kind,
        appData,
      });

      callback({ success: true, id: producer.id });
    } catch (error) {
      console.error('produce error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('consume', async ({ producerPeerId, producerId, rtpCapabilities }, callback) => {
    try {
      if (!currentRoom) throw new Error('Not in a room');

      const peer = currentRoom.getPeer(peerId);
      const producerPeer = currentRoom.getPeer(producerPeerId);
      const producer = producerPeer?.producers.get(producerId);

      if (!producer || !peer) throw new Error('Producer or peer not found');

      if (!currentRoom.router.canConsume({ producerId, rtpCapabilities })) {
        throw new Error('Cannot consume');
      }

      const transport = Array.from(peer.transports.values())[0];
      if (!transport) throw new Error('No transport available');

      const consumer = await transport.consume({
        producerId,
        rtpCapabilities,
        paused: false,
      });

      peer.consumers.set(consumer.id, consumer);

      callback({
        success: true,
        id: consumer.id,
        producerId,
        kind: consumer.kind,
        rtpParameters: consumer.rtpParameters,
      });
    } catch (error) {
      console.error('consume error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('resume-consumer', async ({ consumerId }, callback) => {
    try {
      if (!currentRoom) throw new Error('Not in a room');

      const peer = currentRoom.getPeer(peerId);
      const consumer = peer?.consumers.get(consumerId);

      if (!consumer) throw new Error('Consumer not found');

      await consumer.resume();
      callback({ success: true });
    } catch (error) {
      console.error('resume-consumer error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('close-producer', async ({ producerId }, callback) => {
    try {
      if (!currentRoom) throw new Error('Not in a room');

      const peer = currentRoom.getPeer(peerId);
      const producer = peer?.producers.get(producerId);

      if (producer) {
        producer.close();
        peer?.producers.delete(producerId);
        
        socket.to(currentRoom.id).emit('producer-closed', {
          peerId,
          producerId,
        });
      }

      callback({ success: true });
    } catch (error) {
      console.error('close-producer error:', error);
      callback({ success: false, error: (error as Error).message });
    }
  });

  socket.on('chat-message', ({ message, nickname }) => {
    if (currentRoom) {
      socket.to(currentRoom.id).emit('chat-message', {
        peerId,
        nickname,
        message,
        timestamp: new Date().toISOString(),
      });
    }
  });

  // 손들기 기능
  socket.on('raise-hand', ({ peerId, nickname }) => {
    if (currentRoom) {
      socket.to(currentRoom.id).emit('hand-raised', { peerId, nickname });
    }
  });

  socket.on('disconnect', () => {
    console.log(`Client disconnected: ${socket.id}`);
    
    if (currentRoom) {
      const peer = currentRoom.getPeer(peerId);
      const nickname = peer?.nickname || 'Unknown';
      
      currentRoom.removePeer(peerId);
      
      socket.to(currentRoom.id).emit('peer-left', {
        peerId,
        nickname,
      });

      if (currentRoom.peers.size === 0) {
        currentRoom.close();
        rooms.delete(currentRoom.id);
        console.log(`✓ Room closed: ${currentRoom.id}`);
      }
    }
  });
});

async function startServer() {
  await initializeWorkers();
  
  server.listen(config.listenPort, () => {
    console.log('');
    console.log('╔════════════════════════════════════════╗');
    console.log('║   WebRTC Meet SFU Server Running      ║');
    console.log('║                                        ║');
    console.log(`║   Port: ${config.listenPort}                         ║`);
    console.log(`║   Workers: ${workers.length}                         ║`);
    console.log('║                                        ║');
    console.log('╚════════════════════════════════════════╝');
    console.log('');
  });
}

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});