import { Router } from 'express';
import { getReadiness } from './health.controller';

const router = Router();
router.get('/', getReadiness);

export default router;
