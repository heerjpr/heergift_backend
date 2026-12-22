import {connectDatabase,disconnectDatabase,databaseStatus} from '../config/database.js';
import {Category,Subcategory,Product,Inventory,StoreSettings} from '../models/index.js';
import {env} from '../config/env.js';
try {
 if(env.NODE_ENV==='production') throw new Error('Demo seed is disabled in production');
 await connectDatabase();
 if(databaseStatus()!=='connected') throw new Error('Set MONGODB_URI before seeding');
 const category=await Category.findOneAndUpdate({slug:'gift-hampers'},{$setOnInsert:{name:'Gift Hampers'}},{upsert:true,new:true,runValidators:true});
 const subcategory=await Subcategory.findOneAndUpdate({slug:'birthday-hampers'},{$setOnInsert:{name:'Birthday Hampers',category:category._id}},{upsert:true,new:true,runValidators:true});
 const product=await Product.findOneAndUpdate({slug:'demo-birthday-hamper'},{$setOnInsert:{name:'Demo Birthday Hamper',category:category._id,subcategory:subcategory._id,description:'Sample gift hamper',sku:'DEMO-001',price:149900,type:'hamper',active:false}},{upsert:true,new:true,runValidators:true});
 await Inventory.updateOne({product:product._id,variant:null},{$setOnInsert:{available:10,reserved:0}},{upsert:true,runValidators:true});
 await StoreSettings.updateOne({key:'store'},{$setOnInsert:{name:'Heergift Collection'}},{upsert:true,runValidators:true});
 console.log('Demo seed complete');
} catch(e){console.error(e.message);process.exitCode=1;} finally {await disconnectDatabase();}
