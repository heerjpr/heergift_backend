import app from './app.js';
import { env } from './config/env.js';
import { connectDatabase,disconnectDatabase } from './config/database.js';
try {
  await connectDatabase();
  const server = app.listen(env.PORT);
  server.on('listening',()=>console.log(`Heergift Collection API running on port ${env.PORT}`));
  server.on('error', async err=>{console.error('Server failed:',err.code); await disconnectDatabase(); process.exit(1);});
  let closing = false;
  const shutdown = () => { if(closing) return; closing=true; const timer=setTimeout(()=>process.exit(1),10000); timer.unref(); server.close(async()=>{try{await disconnectDatabase();process.exit(0);}catch{process.exit(1);}}); };
  process.on('SIGINT',shutdown); process.on('SIGTERM',shutdown);
} catch(err) { console.error('Startup failed:',err.message); process.exit(1); }
