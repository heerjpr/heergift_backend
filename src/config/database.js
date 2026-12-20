import mongoose from 'mongoose';
import { env } from './env.js';
export async function connectDatabase() {
  if (!env.MONGODB_URI) {
    if (env.REQUIRE_DATABASE || env.NODE_ENV === 'production') throw new Error('MONGODB_URI is required');
    return;
  }
  await mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 10000, autoIndex: env.NODE_ENV !== 'production' });
}
export const databaseStatus = () => ['disconnected','connected','connecting','disconnecting'][mongoose.connection.readyState] ?? 'unknown';
export const disconnectDatabase = () => mongoose.disconnect();
