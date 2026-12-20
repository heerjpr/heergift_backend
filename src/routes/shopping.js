import {Router} from 'express';
import mongoose from 'mongoose';
import {z} from 'zod';
import {requireAuth} from './auth.js';
import {env} from '../config/env.js';
import {Cart,Wishlist,Product,Variant,Inventory,Category,Subcategory,Coupon,Order,Payment,StoreSettings,User,Review} from '../models/index.js';
import {
  cancelPendingCashfreeOrder,
  confirmPaidOrder,
  createCashfreeOrder,
  fetchCashfreeOrderStatus
} from '../services/cashfree.service.js';
const router=Router(), fail=(status,message)=>Object.assign(new Error(message),{status});
const id=z.string().regex(/^[a-f0-9]{24}$/i);
const line=z.object({product:id,variant:id.nullable().optional(),quantity:z.number().int().min(1).max(99),customization:z.object({recipientName:z.string().max(100).optional(),message:z.string().max(500).optional()}).strict().optional()}).strict();
const lines=z.array(line).max(50);
const address=z.object({name:z.string().trim().min(2).max(100),phone:z.string().regex(/^\d{10}$/),line1:z.string().trim().min(5).max(300),line2:z.string().max(200).optional(),city:z.string().min(2).max(100),state:z.string().min(2).max(100),postalCode:z.string().regex(/^\d{6}$/),country:z.literal('IN').default('IN')}).strict();
const code=z.string().trim().max(50).optional();
function parse(s,v){const r=s.safeParse(v);if(!r.success)throw fail(400,'Invalid shopping input');return r.data;}
const send=(res,data)=>res.json({success:true,data});
router.use('/customer',requireAuth('customer'),(req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)){if(req.get('origin')&&!env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).includes(req.get('origin')))throw fail(403,'Origin not allowed');if(!req.is('application/json'))throw fail(415,'JSON required');}next();});
async function price(items, couponCode, session, reserve=false){
 if(!items.length)throw fail(400,'Cart is empty');
 const result=[], counts=new Map();let subtotal=0;
 for(const item of items){const p=await Product.findOne({_id:item.product,active:true}).session(session);if(!p||!await Category.exists({_id:p.category,active:true}).session(session)||(p.subcategory&&!await Subcategory.exists({_id:p.subcategory,category:p.category,active:true}).session(session)))throw fail(409,'Product unavailable');
 const v=item.variant?await Variant.findOne({_id:item.variant,product:p.id,active:true}).session(session):null;
 if(item.variant&&!v||!v&&await Variant.exists({product:p.id,active:true}).session(session))throw fail(409,'Select an available variant');
 if(p.type!=='customizable'&&(item.customization?.message||item.customization?.recipientName))throw fail(400,'Personalization unavailable');
 const key=p.id+':'+(v?.id||'');const entry=counts.get(key)||{product:p.id,variant:v?.id??null,quantity:0};entry.quantity+=item.quantity;counts.set(key,entry);
 const unitPrice=v?.price??p.salePrice??p.price;subtotal+=unitPrice*item.quantity;if(!Number.isSafeInteger(subtotal))throw fail(400,'Total too large');result.push({item,name:p.name,sku:v?.sku??p.sku,unitPrice});}
 for(const {product,variant,quantity} of counts.values()){const filter={product,variant,available:{$gte:quantity}};const stock=reserve?await Inventory.findOneAndUpdate(filter,{$inc:{available:-quantity}},{session}):await Inventory.findOne(filter).session(session);if(!stock)throw fail(409,'Insufficient stock');}
 let coupon,discount=0;if(couponCode){const now=new Date();const filter={code:couponCode.toUpperCase(),active:true,minOrder:{$lte:subtotal},$and:[{$or:[{startsAt:null},{startsAt:{$lte:now}}]},{$or:[{expiresAt:null},{expiresAt:{$gt:now}}]},{$or:[{usageLimit:null},{$expr:{$lt:['$used','$usageLimit']}}]}]};coupon=reserve?await Coupon.findOneAndUpdate(filter,{$inc:{used:1}},{session}):await Coupon.findOne(filter).session(session);if(!coupon)throw fail(400,'Coupon unavailable');discount=Math.min(subtotal,coupon.maxDiscount??subtotal,coupon.type==='percentage'?Math.floor(subtotal*coupon.value/100):coupon.value);}
 const settings=await StoreSettings.findOne({key:'store'}).session(session);const shippingFee=settings?.freeShippingThreshold!=null&&subtotal-discount>=settings.freeShippingThreshold?0:settings?.shippingFee??0;const tax=0,total=subtotal-discount+shippingFee+tax;if(!Number.isSafeInteger(total))throw fail(400,'Total too large');return {items:result,subtotal,discount,shippingFee,tax,total,coupon:coupon?._id};}
router.get('/customer/cart',async(req,res)=>send(res,(await Cart.findOne({user:req.account.id}))?.items??[]));
router.put('/customer/cart',async(req,res)=>{const items=parse(lines,req.body.items);if(items.length)await price(items,undefined,null);send(res,(await Cart.findOneAndUpdate({user:req.account.id},{$set:{items}},{upsert:true,new:true,runValidators:true})).items);});
router.get('/customer/wishlist',async(req,res)=>send(res,(await Wishlist.findOne({user:req.account.id}).populate('products'))?.products.filter(p=>p.active)??[]));
router.put('/customer/wishlist',async(req,res)=>{const products=[...new Set(parse(z.array(id).max(100),req.body.products))];if(await Product.countDocuments({_id:{$in:products},active:true})!==products.length)throw fail(400,'Invalid wishlist product');await Wishlist.findOneAndUpdate({user:req.account.id},{$set:{products}},{upsert:true,runValidators:true});send(res,products);});
router.get('/customer/addresses',(req,res)=>send(res,req.account.addresses));
router.put('/customer/addresses',async(req,res)=>{const addresses=parse(z.array(address).max(10),req.body.addresses);await User.updateOne({_id:req.account.id},{$set:{addresses}},{runValidators:true});send(res,addresses);});
router.post('/customer/checkout/quote',async(req,res)=>{const d=parse(z.object({items:lines,coupon:code}).strict(),req.body);send(res,await price(d.items,d.coupon,null));});
router.post('/customer/checkout',async(req,res)=>{const d=parse(z.object({items:lines,coupon:code,shippingAddress:address,requestId:z.string().uuid(),paymentMethod:z.enum(['cod','cashfree']).default('cod')}).strict(),req.body);const orderNumber='GFT-'+d.requestId;const session=await mongoose.startSession();let order,cashfree;try{await session.withTransaction(async()=>{order=await Order.findOne({user:req.account.id,orderNumber}).session(session);if(order){if(order.paymentMethod==='cashfree'&&order.status==='pending'){const existing=await fetchCashfreeOrderStatus(order.orderNumber);cashfree={paymentSessionId:existing.paymentSessionId,cfOrderId:existing.cfOrderId,orderId:order.orderNumber,mode:existing.mode};}return;}const totals=await price(d.items,d.coupon,session,true);const initialStatus=d.paymentMethod==='cod'?'confirmed':'pending';[order]=await Order.create([{...totals,user:req.account.id,orderNumber,shippingAddress:d.shippingAddress,paymentMethod:d.paymentMethod,status:initialStatus,statusHistory:[{status:initialStatus,at:new Date()}]}],{session});await Payment.create([{order:order.id,provider:d.paymentMethod,...(d.paymentMethod==='cashfree'?{providerOrderId:orderNumber}:{}),amount:order.total,status:'pending'}],{session});if(d.paymentMethod==='cod'){await Cart.updateOne({user:req.account.id},{$set:{items:[]}},{session});}else{const origins=env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).filter(Boolean);const origin=origins.includes(req.get('origin'))?req.get('origin'):origins[0];const returnUrl=origin?`${origin}/checkout?cf_order_id=${encodeURIComponent(orderNumber)}`:undefined;cashfree=await createCashfreeOrder({orderId:orderNumber,amountPaise:order.total,customer:{id:req.account.id,name:d.shippingAddress.name,email:req.account.email,phone:d.shippingAddress.phone},returnUrl});}});}finally{await session.endSession();}send(res,cashfree?{...order.toObject(),cashfree}:order);});
router.post('/customer/checkout/cashfree/verify',async(req,res)=>{const {orderId}=parse(z.object({orderId:z.string().trim().min(5).max(100)}).strict(),req.body);const existing=await Order.findOne({user:req.account.id,orderNumber:orderId,paymentMethod:'cashfree'});if(!existing)throw fail(404,'Order not found');if(existing.status==='confirmed'||existing.status==='processing'||existing.status==='shipped'||existing.status==='delivered')return send(res,{order:existing,verified:true,paymentStatus:'paid'});const status=await fetchCashfreeOrderStatus(orderId);if(!status.paid)throw fail(409,`Payment is ${status.paymentStatus||'pending'}`);const order=await confirmPaidOrder(orderId,status.cfPaymentId,status.paidAmountPaise);send(res,{order,verified:true,paymentStatus:'paid'});});
router.post('/customer/checkout/cashfree/cancel',async(req,res)=>{const {orderId}=parse(z.object({orderId:z.string().trim().min(5).max(100)}).strict(),req.body);const existing=await Order.findOne({user:req.account.id,orderNumber:orderId,paymentMethod:'cashfree'});if(!existing)throw fail(404,'Order not found');if(existing.status!=='pending')return send(res,{order:existing,verified:existing.status!=='cancelled'});try{const status=await fetchCashfreeOrderStatus(orderId);if(status.paid){const order=await confirmPaidOrder(orderId,status.cfPaymentId,status.paidAmountPaise);return send(res,{order,verified:true,paymentStatus:'paid'});}}catch{}const order=await cancelPendingCashfreeOrder(orderId,req.account.id);send(res,{order,verified:false,paymentStatus:'failed'});});
router.get('/customer/orders',async(req,res)=>send(res,await Order.find({user:req.account.id}).sort({createdAt:-1}).limit(100)));
router.post('/customer/products/:slug/reviews',async(req,res)=>{
  const productSlug=parse(z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),req.params.slug);
  const d=parse(z.object({rating:z.number().int().min(1).max(5),comment:z.string().trim().max(2000).optional()}).strict(),req.body);
  const p=await Product.findOne({slug:productSlug,active:true}).select('_id').lean();
  if(!p)throw fail(404,'Product not found');
  const review=await Review.findOneAndUpdate(
    {user:req.account.id,product:p._id},
    {$set:{rating:d.rating,comment:d.comment||'',status:'approved'}},
    {upsert:true,new:true,runValidators:true}
  ).populate('user','name');
  const reviews=await Review.find({product:p._id,status:'approved'}).populate('user','name').sort({createdAt:-1}).lean();
  const ratingCount=reviews.length;
  const ratingAverage=ratingCount?Number((reviews.reduce((sum,r)=>sum+r.rating,0)/ratingCount).toFixed(1)):0;
  send(res,{review,reviews,ratingCount,ratingAverage});
});
export default router;
