import os from 'os';
import { RtpCodecCapability } from 'mediasoup/node/lib/rtpParametersTypes';

export const config = {
  listenIp: '0.0.0.0',
  listenPort: parseInt(process.env.PORT || '3001'),
  
  mediasoup: {
    numWorkers: Math.min(Object.keys(os.cpus()).length, 4), // Object.keys(os.cpus()).length,
    worker: {
      rtcMinPort: 20000,
      rtcMaxPort: 20100,
      logLevel: 'warn' as const,
      logTags: ['info', 'ice', 'dtls', 'rtp', 'srtp', 'rtcp'],
    },
    router: {
      mediaCodecs: [
        {
          kind: 'audio',
          mimeType: 'audio/opus',
          clockRate: 48000,
          channels: 2,
        },
        {
          kind: 'video',
          mimeType: 'video/VP8',
          clockRate: 90000,
          parameters: {
            'x-google-start-bitrate': 1000,
          },
        },
      ] as RtpCodecCapability[],
    },
    webRtcTransport: {
      listenIps: [
        {
          ip: '0.0.0.0',
          announcedIp: process.env.RENDER_EXTERNAL_URL 
            ? new URL(process.env.RENDER_EXTERNAL_URL).hostname 
            : undefined,
        },
      ],
      maxIncomingBitrate: 1500000,
      initialAvailableOutgoingBitrate: 1000000,
      enableUdp: true,
      enableTcp: true,
      preferUdp: true,
    },
  },
};