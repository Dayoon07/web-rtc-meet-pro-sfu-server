import { Router, WebRtcTransport, Producer, Consumer } from 'mediasoup/node/lib/types';

export interface Peer {
  id: string;
  nickname: string;
  transports: Map<string, WebRtcTransport>;
  producers: Map<string, Producer>;
  consumers: Map<string, Consumer>;
}

export interface Room {
  id: string;
  title: string;
  router: Router;
  peers: Map<string, Peer>;
}