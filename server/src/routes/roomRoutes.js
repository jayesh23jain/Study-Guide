import { Router } from 'express';
import {
  createRoom,
  listMyRooms,
  getRoomByCode,
  removeGuest,
  rotateRoomLink,
  deleteRoom,
} from '../controllers/roomController.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { roomRateLimiter } from '../middleware/rateLimit.js';

const router = Router();

// Mounted at /api/rooms in app.js — every study room route requires login
router.get('/', requireAuth, listMyRooms);
router.post('/', requireAuth, roomRateLimiter, createRoom);
router.get('/:roomCode', requireAuth, getRoomByCode);
router.delete('/:roomCode', requireAuth, roomRateLimiter, deleteRoom);
router.post('/:roomCode/remove-guest', requireAuth, roomRateLimiter, removeGuest);
router.post('/:roomCode/rotate-link', requireAuth, roomRateLimiter, rotateRoomLink);

export default router;
