import * as models from '../models/index.js';
import {connectDatabase,disconnectDatabase,databaseStatus} from '../config/database.js';
try {await connectDatabase(); if(databaseStatus()!=='connected') throw new Error('Database required'); for(const model of Object.values(models)) await model.createIndexes(); console.log('Indexes created');} catch(e){console.error(e.message);process.exitCode=1;} finally{await disconnectDatabase();}
