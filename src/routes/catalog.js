import {Router} from 'express';
import {createHash} from 'node:crypto';
import dotenv from 'dotenv';
import {requireAuth,requireRole} from './auth.js';
import {env} from '../config/env.js';
import {Category,Subcategory,Product,Variant,Inventory,Coupon,Banner,Review} from '../models/index.js';
import {z} from 'zod';
import mongoose from 'mongoose';
const router=Router(), admin=Router();
const fail=(status,message)=>Object.assign(new Error(message),{status});
const id=z.string().regex(/^[a-f0-9]{24}$/i), name=z.string().trim().min(1).max(200), slug=z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), money=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), active=z.boolean().optional();
const image=z.object({url:z.string().url().refine(x=>['images.unsplash.com','res.cloudinary.com'].includes(new URL(x).hostname)&&x.startsWith('https://')),alt:z.string().optional(),publicId:z.string().optional()}).strict();
const schemas={categories:z.object({name,slug,active,description:z.string().optional(),image:image.nullable().optional()}),subcategories:z.object({name,slug,active,category:id}),products:z.object({name,slug,active,category:id,subcategory:id.nullable().optional(),description:z.string().min(1).max(20000),sku:name,price:money,salePrice:money.nullable().optional(),images:z.array(image).max(5).optional(),type:z.enum(['standard','hamper','customizable']).optional(),featured:z.boolean().optional(),seo:z.object({title:z.string().optional(),description:z.string().optional(),keywords:z.array(z.string()).optional()}).strict().optional()}),variants:z.object({product:id,name,sku:name,price:money,active,attributes:z.record(z.string(),z.string()).optional()})};
const couponSchema=z.object({code:z.string().trim().min(2).max(50).transform(v=>v.toUpperCase()),type:z.enum(['fixed','percentage']),value:money,minOrder:money.default(0),maxDiscount:money.nullable().optional(),startsAt:z.coerce.date().nullable().optional(),expiresAt:z.coerce.date().nullable().optional(),usageLimit:z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).nullable().optional(),active:z.boolean().default(true)}).strict().refine(d=>d.type!=='percentage'||d.value<=100,{message:'Percentage cannot exceed 100'}).refine(d=>!d.startsAt||!d.expiresAt||d.expiresAt>d.startsAt,{message:'Expiry date must be after start date'});
const bannerSchema=z.object({title:z.string().trim().max(200).optional(),subtitle:z.string().trim().max(500).optional(),image,mobileImage:image.nullable().optional(),link:z.string().trim().max(500).refine(v=>!v||v.startsWith('/')||v.startsWith('https://'),'Link must start with / or https://').optional(),position:z.number().int().min(0).max(10000).default(0),active:z.boolean().default(true)}).strict();
const models={categories:Category,subcategories:Subcategory,products:Product,variants:Variant};
function parse(s,v){const r=s.safeParse(v);if(!r.success)throw fail(400,r.error.issues.map(i=>i.path.join('.')+': '+i.message).join('; '));return r.data;}
const send=(res,data,status=200)=>res.status(status).json({success:true,data});
const paging=z.object({page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(100).default(24)});
async function list(req,res,Model,filter,sort={createdAt:-1}){const {page,limit}=parse(paging,req.query);const [data,total]=await Promise.all([Model.find(filter).sort(sort).skip((page-1)*limit).limit(limit).lean(),Model.countDocuments(filter)]);res.json({success:true,data,pagination:{page,limit,total,pages:Math.ceil(total/limit)}});}
router.get('/categories',(req,res)=>list(req,res,Category,{active:true}));
router.get('/banners',async(req,res)=>send(res,await Banner.find({active:true}).sort({position:1,createdAt:-1}).limit(20).lean()));
router.get('/subcategories',async(req,res)=>{const cats=await Category.find({active:true}).distinct('_id');const filter={active:true,category:{$in:cats}};if(req.query.category){const c=parse(id,req.query.category);filter.category={$in:cats.filter(x=>String(x)===c)};}await list(req,res,Subcategory,filter);});
async function visible(){const cats=await Category.find({active:true}).distinct('_id');const subs=await Subcategory.find({active:true,category:{$in:cats}}).distinct('_id');return {active:true,category:{$in:cats},$or:[{subcategory:null},{subcategory:{$in:subs}}]};}
router.get('/products',async(req,res)=>{const q=parse(z.object({search:z.string().max(100).optional(),category:id.optional(),subcategory:id.optional(),minPrice:z.coerce.number().int().nonnegative().optional(),maxPrice:z.coerce.number().int().nonnegative().optional(),sort:z.enum(['new','price-asc','price-desc','name','featured']).default('new'),featured:z.enum(['true','false']).optional()}),req.query);const f=await visible();if(q.category)f.category.$in=f.category.$in.filter(x=>String(x)===q.category);if(q.subcategory)f.$and=[{subcategory:new mongoose.Types.ObjectId(q.subcategory)}];if(q.search)f.$text={$search:q.search};if(q.featured)f.featured=q.featured==='true';if(q.minPrice!==undefined||q.maxPrice!==undefined){const effective={$ifNull:['$salePrice','$price']};f.$expr={$and:[...(q.minPrice!==undefined?[{$gte:[effective,q.minPrice]}]:[]),...(q.maxPrice!==undefined?[{$lte:[effective,q.maxPrice]}]:[])]};}const {page,limit}=parse(paging,req.query);const sort={new:{createdAt:-1},'price-asc':{effectivePrice:1},'price-desc':{effectivePrice:-1},name:{name:1},featured:{featured:-1,createdAt:-1}}[q.sort];const [data,total]=await Promise.all([Product.aggregate([{$match:f},{$addFields:{effectivePrice:{$ifNull:['$salePrice','$price']}}},{$sort:{...sort,_id:1}},{$skip:(page-1)*limit},{$limit:limit}]),Product.countDocuments(f)]);res.json({success:true,data,pagination:{page,limit,total,pages:Math.ceil(total/limit)}});});
router.get('/products/:slug',async(req,res)=>{
  const vis=await visible();
  const p=await Product.findOne({...vis,slug:parse(slug,req.params.slug)}).lean();
  if(!p)throw fail(404,'Product not found');
  const [cat,variants,stock,reviews,sameCat]=await Promise.all([
    Category.findById(p.category).select('name').lean(),
    Variant.find({product:p._id,active:true}).lean(),
    Inventory.find({product:p._id}).select('variant available -_id').lean(),
    Review.find({product:p._id,status:'approved'}).populate('user','name').sort({createdAt:-1}).lean(),
    Product.find({...vis,_id:{$ne:p._id},category:p.category}).sort({featured:-1,createdAt:-1}).limit(5).lean()
  ]);
  let similar=sameCat;
  if(similar.length<5){
    const exclude=[p._id,...similar.map(s=>s._id)];
    const extra=await Product.find({...vis,_id:{$nin:exclude}}).sort({featured:-1,createdAt:-1}).limit(5-similar.length).lean();
    similar=[...similar,...extra];
  }
  const ratingCount=reviews.length;
  const ratingAverage=ratingCount?Number((reviews.reduce((sum,r)=>sum+r.rating,0)/ratingCount).toFixed(1)):0;
  send(res,{...p,categoryName:cat?.name,variants,stock,reviews,ratingCount,ratingAverage,similar});
});
router.get('/products/:slug/reviews',async(req,res)=>{
  const p=await Product.findOne({...await visible(),slug:parse(slug,req.params.slug)}).select('_id').lean();
  if(!p)throw fail(404,'Product not found');
  const reviews=await Review.find({product:p._id,status:'approved'}).populate('user','name').sort({createdAt:-1}).lean();
  const ratingCount=reviews.length;
  const ratingAverage=ratingCount?Number((reviews.reduce((sum,r)=>sum+r.rating,0)/ratingCount).toFixed(1)):0;
  send(res,{reviews,ratingCount,ratingAverage});
});
admin.use(requireAuth('admin'),requireRole('admin','superadmin'));
admin.use((req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)){const origin=req.get('origin');if(origin&&!env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).includes(origin))throw fail(403,'Origin not allowed');if(!req.is('application/json'))throw fail(415,'JSON required');}next();});
async function check(key,d,old){if(d.category&&!await Category.exists({_id:d.category}))throw fail(400,'Category not found');if(key==='products'&&d.subcategory&&!await Subcategory.exists({_id:d.subcategory,category:d.category}))throw fail(400,'Subcategory does not belong to category');if(key==='variants'&&!await Product.exists({_id:d.product}))throw fail(400,'Product not found');if(old&&key==='subcategories'&&String(old.category)!==String(d.category)&&await Product.exists({subcategory:old._id}))throw fail(409,'Subcategory is in use');if(old&&key==='variants'&&String(old.product)!==String(d.product))throw fail(409,'Variant product cannot change');}
for(const [key,Model] of Object.entries(models)){admin.get('/'+key,(req,res)=>list(req,res,Model,{}));admin.post('/'+key,async(req,res)=>{const d=parse(schemas[key].strict(),req.body);if(key==='categories'&&d.image===null)delete d.image;await check(key,d);send(res,await Model.create(d),201);});admin.put('/'+key+'/:id',async(req,res)=>{const doc=await Model.findById(parse(id,req.params.id));if(!doc)throw fail(404,'Record not found');const d=parse(schemas[key].strict(),req.body);await check(key,d,doc);if(key==='categories'&&d.image===null)d.image=undefined;if(key==='products'){d.subcategory=d.subcategory??null;d.salePrice=d.salePrice??null;}doc.set(d);send(res,await doc.save());});admin.delete('/'+key+'/:id',async(req,res)=>{const doc=await Model.findByIdAndUpdate(parse(id,req.params.id),{active:false},{new:true});if(!doc)throw fail(404,'Record not found');send(res,doc);});}
admin.post('/uploads/signature',(req,res)=>{dotenv.config({override:true,quiet:true});const cloudName=(process.env.CLOUDINARY_CLOUD_NAME||env.CLOUDINARY_CLOUD_NAME||'').trim(),apiKey=(process.env.CLOUDINARY_API_KEY||env.CLOUDINARY_API_KEY||'').trim(),apiSecret=(process.env.CLOUDINARY_API_SECRET||env.CLOUDINARY_API_SECRET||'').trim(),folder=(process.env.CLOUDINARY_FOLDER||env.CLOUDINARY_FOLDER||'giftora').trim();if(!cloudName||!apiKey||!apiSecret)throw fail(400,'Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET in backend/.env');const timestamp=Math.floor(Date.now()/1000);const signature=createHash('sha1').update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`).digest('hex');send(res,{cloudName,apiKey,timestamp,folder,signature});});
admin.get('/coupons',(req,res)=>list(req,res,Coupon,{}));
admin.post('/coupons',async(req,res)=>{const d=parse(couponSchema,req.body);send(res,await Coupon.create(d),201);});
admin.put('/coupons/:id',async(req,res)=>{const doc=await Coupon.findById(parse(id,req.params.id));if(!doc)throw fail(404,'Record not found');const d=parse(couponSchema,req.body);doc.set({ ...d, maxDiscount:d.maxDiscount??null, startsAt:d.startsAt??null, expiresAt:d.expiresAt??null, usageLimit:d.usageLimit??null });send(res,await doc.save());});
admin.delete('/coupons/:id',async(req,res)=>{const doc=await Coupon.findByIdAndUpdate(parse(id,req.params.id),{active:false},{new:true});if(!doc)throw fail(404,'Record not found');send(res,doc);});
admin.get('/banners',(req,res)=>list(req,res,Banner,{},{position:1,createdAt:-1}));
admin.post('/banners',async(req,res)=>{const d=parse(bannerSchema,req.body);if(d.mobileImage===null)delete d.mobileImage;send(res,await Banner.create(d),201);});
admin.put('/banners/:id',async(req,res)=>{const doc=await Banner.findById(parse(id,req.params.id));if(!doc)throw fail(404,'Record not found');const d=parse(bannerSchema,req.body);if(d.mobileImage===null)d.mobileImage=undefined;doc.set({title:undefined,subtitle:undefined,link:undefined,...d});send(res,await doc.save());});
admin.delete('/banners/:id',async(req,res)=>{const doc=await Banner.findByIdAndUpdate(parse(id,req.params.id),{active:false},{new:true});if(!doc)throw fail(404,'Record not found');send(res,doc);});
admin.get('/inventory',(req,res)=>list(req,res,Inventory,{}));
admin.put('/inventory',async(req,res)=>{const d=parse(z.object({product:id,variant:id.nullable().optional(),available:money,lowStockThreshold:money.default(5)}).strict(),req.body);if(!await Product.exists({_id:d.product})||(d.variant&&!await Variant.exists({_id:d.variant,product:d.product})))throw fail(400,'Invalid product or variant');const {product,variant,available,lowStockThreshold}=d;send(res,await Inventory.findOneAndUpdate({product,variant:variant??null},{$set:{available,lowStockThreshold},$setOnInsert:{reserved:0}},{upsert:true,new:true,runValidators:true}));});
router.use('/admin',admin);export default router;
