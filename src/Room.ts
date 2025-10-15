import { Router } from 'mediasoup/node/lib/types';
import { Peer } from './types';

export class Room {
  public id: string;
  public title: string;
  public router: Router;
  public peers: Map<string, Peer>;

  constructor(id: string, title: string, router: Router) {
    this.id = id;
    this.title = title;
    this.router = router;
    this.peers = new Map();
  }

  addPeer(peerId: string, nickname: string): Peer {
    const peer: Peer = {
      id: peerId,
      nickname,
      transports: new Map(),
      producers: new Map(),
      consumers: new Map(),
    };
    this.peers.set(peerId, peer);
    return peer;
  }

  getPeer(peerId: string): Peer | undefined {
    return this.peers.get(peerId);
  }

  removePeer(peerId: string): void {
    const peer = this.peers.get(peerId);
    if (peer) {
      peer.transports.forEach(transport => transport.close());
      this.peers.delete(peerId);
    }
  }

  getPeerList(): Array<{ id: string; nickname: string }> {
    return Array.from(this.peers.values()).map(peer => ({
      id: peer.id,
      nickname: peer.nickname,
    }));
  }

  close(): void {
    this.peers.forEach(peer => {
      peer.transports.forEach(transport => transport.close());
    });
    this.peers.clear();
    this.router.close();
  }
}