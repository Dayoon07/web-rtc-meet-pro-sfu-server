import jwt from 'jsonwebtoken';

const SECRET = process.env.JWT_SECRET || '1234';

export function generateToken(roomId: string, nickname: string) {
  return jwt.sign({ roomId, nickname }, SECRET, { expiresIn: '2h' });
}

export function verifyToken(token: string) {
  return jwt.verify(token, SECRET);
}