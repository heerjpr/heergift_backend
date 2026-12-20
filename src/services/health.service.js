import { databaseStatus } from '../config/database.js';
export function getHealth() { return { service: 'giftora-api', status: 'ok', database: databaseStatus() }; }
