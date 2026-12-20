import {Router} from 'express';
import mongoose from 'mongoose';
import {z} from 'zod';
import {requireAuth,requireRole} from './auth.js';
import {env} from '../config/env.js';
import {Order,Payment,Inventory,Coupon,User} from '../models/index.js';
const router=Router(), admin=Router(), customer=Router();
const fail=(status,message)=>Object.assign(new Error(message),{status});
const send=(res,data)=>res.json({success:true,data});
const id=z.string().regex(/^[a-f0-9]{24}$/i);
const states=['pending','confirmed','processing','shipped','delivered','cancelled'];
const transitions={pending:['confirmed','cancelled'],confirmed:['processing','cancelled'],processing:['shipped','cancelled'],shipped:['delivered'],delivered:[],cancelled:[]};
function parse(schema,value){const r=schema.safeParse(value);if(!r.success)throw fail(400,'Invalid input');return r.data;}
function guard(req,res,next){if(!['GET','HEAD','OPTIONS'].includes(req.method)){if(req.get('origin')&&!env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).includes(req.get('origin')))throw fail(403,'Origin not allowed');if(!req.is('application/json'))throw fail(415,'JSON required');}next();}
admin.use(requireAuth('admin'),requireRole('admin','superadmin'),guard);customer.use(requireAuth('customer'),guard);
async function list(req,res,Model,filter={},fields,populate){const {page,limit}=parse(z.object({page:z.coerce.number().int().min(1).max(10000).default(1),limit:z.coerce.number().int().min(1).max(100).default(20)}),req.query);let q=Model.find(filter).select(fields||'').sort({createdAt:-1,_id:-1}).skip((page-1)*limit).limit(limit);if(populate)q=q.populate(populate);const [data,total]=await Promise.all([q.lean(),Model.countDocuments(filter)]);res.json({success:true,data,pagination:{page,total,pages:Math.ceil(total/limit)}});}
async function transaction(fn){const s=await mongoose.startSession();try{return await s.withTransaction(()=>fn(s));}finally{await s.endSession();}}
async function change(orderId,target,user){return transaction(async s=>{const o=await Order.findOne({_id:orderId,...(user?{user}:{})}).session(s);if(!o)throw fail(404,'Order not found');if(o.status===target)return o;if(!transitions[o.status]?.includes(target))throw fail(409,'Invalid order transition');if(user&&(!['pending','confirmed'].includes(o.status)||target!=='cancelled'))throw fail(409,'Cancellation unavailable');if(target==='cancelled'){const p=await Payment.findOne({order:o.id,provider:'cod',status:'pending'}).session(s);if(!p||o.paymentMethod!=='cod')throw fail(409,'Payment requires manual review');for(const {item} of o.items){const r=await Inventory.updateOne({product:item.product,variant:item.variant??null},{$inc:{available:item.quantity}},{session:s});if(!r.matchedCount)throw fail(409,'Inventory record missing');}if(o.coupon)await Coupon.updateOne({_id:o.coupon,used:{$gt:0}},{$inc:{used:-1}},{session:s});p.status='failed';await p.save({session:s});}o.status=target;o.statusHistory.push({status:target,at:new Date()});await o.save({session:s});return o;});}
admin.get('/orders',(req,res)=>{const f={};if(req.query.status)f.status=parse(z.enum(states),req.query.status);if(req.query.search)f.orderNumber={$regex:parse(z.string().max(100),req.query.search).replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'$options':'i'};return list(req,res,Order,f,'',{path:'user',select:'name email phone'});});
admin.get('/orders/:id',async(req,res)=>{const o=await Order.findById(parse(id,req.params.id)).populate('user','name email phone').populate('items.item.product','name slug images').populate('coupon','code type value');if(!o)throw fail(404,'Order not found');send(res,o);});
admin.patch('/orders/:id/status',async(req,res)=>{const updated=await change(parse(id,req.params.id),parse(z.enum(states),req.body.status));const o=await Order.findById(updated._id).populate('user','name email phone').populate('items.item.product','name slug images').populate('coupon','code type value');send(res,o);});
admin.get('/payments',(req,res)=>list(req,res,Payment));
admin.patch('/payments/:id/collect',async(req,res)=>send(res,await transaction(async s=>{const p=await Payment.findById(parse(id,req.params.id)).session(s);if(!p||p.provider!=='cod')throw fail(404,'COD payment not found');const o=await Order.findById(p.order).session(s);if(o?.status!=='delivered'||!['pending','paid'].includes(p.status))throw fail(409,'Only delivered COD orders can be collected');p.status='paid';return p.save({session:s});})));
admin.get('/customers',(req,res)=>list(req,res,User,{},'name email phone active createdAt'));
admin.get('/analytics',async(req,res)=>{const [orders,customers,revenue,bestsellers,statuses]=await Promise.all([Order.countDocuments(),User.countDocuments(),Payment.aggregate([{$match:{status:'paid'}},{$group:{_id:null,total:{$sum:{$subtract:['$amount','$refundedAmount']}}}}]),Order.aggregate([{$match:{status:'delivered'}},{$unwind:'$items'},{$group:{_id:'$items.item.product',name:{$first:'$items.name'},quantity:{$sum:'$items.item.quantity'}}},{$sort:{quantity:-1}},{$limit:10}]),Order.aggregate([{$group:{_id:'$status',count:{$sum:1}}}])]);send(res,{orders,customers,revenue:revenue[0]?.total??0,bestsellers,statuses});});
customer.get('/orders/:id',async(req,res)=>{const o=await Order.findOne({_id:parse(id,req.params.id),user:req.account.id});if(!o)throw fail(404,'Order not found');send(res,o);});
customer.post('/orders/:id/cancel',async(req,res)=>send(res,await change(parse(id,req.params.id),'cancelled',req.account.id)));
router.use('/admin',admin);router.use('/customer',customer);export default router;
