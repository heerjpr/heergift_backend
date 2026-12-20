import {Router} from 'express';
import {rateLimit} from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import User from '../models/User.js';
import Admin from '../models/Admin.js';
import Session from '../models/Session.js';
import {env} from '../config/env.js';
const fail=(status,message)=>Object.assign(new Error(message),{status});
const hash=t=>createHash('sha256').update(t).digest('hex');
const options={httpOnly:true,secure:env.NODE_ENV==='production',sameSite:'lax',path:'/api/v1'};
const ttl=7*86400000;
const password=z.string().min(12).max(72).refine(v=>Buffer.byteLength(v)<=72);
const login=z.object({email:z.string().trim().email().toLowerCase(),password:z.string().min(1).max(72).refine(v=>Buffer.byteLength(v)<=72)}).strict();
const registration=login.extend({name:z.string().trim().min(2).max(100),password}).strict();
function parse(schema,body){const r=schema.safeParse(body);if(!r.success)throw fail(400,'Invalid input');return r.data;}
const model=k=>k==='admin'?Admin:User;
const publicAccount=(a,k)=>({id:a.id,name:a.name,email:a.email,role:k==='admin'?a.role:'customer',...(k==='customer'?{phone:a.phone,addresses:a.addresses}:{})});
function secret(type){const s=type==='access'?env.JWT_ACCESS_SECRET:env.JWT_REFRESH_SECRET;if(!s||s.length<32||env.JWT_ACCESS_SECRET===env.JWT_REFRESH_SECRET)throw fail(503,'Authentication is not configured');return s;}
function sign(type,a,k,sid){return jwt.sign({kind:k,sid,type},secret(type),{algorithm:'HS256',subject:String(a),jwtid:randomUUID(),issuer:'giftora',audience:type,expiresIn:type==='access'?'15m':'7d'});}
function verify(type,t,k){try{const p=jwt.verify(t,secret(type),{algorithms:['HS256'],issuer:'giftora',audience:type});if(p.kind!==k||p.type!==type)throw Error();return p;}catch(e){if(e.status===503)throw e;throw fail(401,'Invalid or expired session');}}
function cookies(res,k,access,refresh){res.cookie(`${k}_access`,access,{...options,maxAge:900000});res.cookie(`${k}_refresh`,refresh,{...options,maxAge:ttl});}
async function issue(res,a,k){const s=new Session({accountId:a.id,kind:k,expiresAt:new Date(Date.now()+ttl)});const refresh=sign('refresh',a.id,k,s.id);const access=sign('access',a.id,k,s.id);s.tokenHash=hash(refresh);await s.save();cookies(res,k,access,refresh);}
export const requireAuth=k=>async(req,res,next)=>{const p=verify('access',req.cookies[`${k}_access`],k);const s=await Session.exists({_id:p.sid,accountId:p.sub,kind:k,expiresAt:{$gt:new Date()}});const a=s&&await model(k).findOne({_id:p.sub,active:true});if(!a)throw fail(401,'Session expired');req.account=a;next();};
export const requireRole=(...roles)=>(req,res,next)=>{if(!roles.includes(req.account?.role))throw fail(403,'Forbidden');next();};
async function findAccount(type,t,k){if(!t)return null;try{const p=verify(type,t,k);const f={_id:p.sid,accountId:p.sub,kind:k,expiresAt:{$gt:new Date()}};if(type==='refresh')f.tokenHash=hash(t);const s=await Session.exists(f);return s?await model(k).findOne({_id:p.sub,active:true}):null;}catch(e){if(e.status===503)throw e;return null;}}
const router=Router();
router.use((req,res,next)=>{if(!['GET','HEAD','OPTIONS'].includes(req.method)){const origin=req.get('origin');if(origin&&!env.CLIENT_ORIGINS.split(',').map(x=>x.trim()).includes(origin))throw fail(403,'Origin not allowed');if(!req.is('application/json'))throw fail(415,'JSON required');}next();});
const limit=rateLimit({windowMs:15*60000,limit:15,standardHeaders:'draft-7',legacyHeaders:false});
router.post('/customer/register',limit,async(req,res)=>{secret('access');secret('refresh');const {name,email,password:p}=parse(registration,req.body);let a;try{a=await User.create({name,email,passwordHash:await bcrypt.hash(p,12)});}catch(e){if(e.code===11000)throw fail(409,'Email already registered');throw e;}await issue(res,a,'customer');res.status(201).json({success:true,data:publicAccount(a,'customer')});});
for(const k of ['customer','admin']){
router.post(`/${k}/login`,limit,async(req,res)=>{const {email,password:p}=parse(login,req.body);const a=await model(k).findOne({email,active:true}).select('+passwordHash');if(!a||!await bcrypt.compare(p,a.passwordHash))throw fail(401,'Invalid credentials');await issue(res,a,k);res.json({success:true,data:publicAccount(a,k)});});
router.post(`/${k}/refresh`,async(req,res)=>{const t=req.cookies[`${k}_refresh`];const p=verify('refresh',t,k);const a=await model(k).findOne({_id:p.sub,active:true});if(!a)throw fail(401,'Invalid session');const refresh=sign('refresh',a.id,k,p.sid);const access=sign('access',a.id,k,p.sid);const s=await Session.findOneAndUpdate({_id:p.sid,accountId:a.id,kind:k,tokenHash:hash(t),expiresAt:{$gt:new Date()}},{$set:{tokenHash:hash(refresh),expiresAt:new Date(Date.now()+ttl)}});if(!s)throw fail(401,'Refresh token already used or expired');cookies(res,k,access,refresh);res.json({success:true,data:publicAccount(a,k)});});
router.post(`/${k}/logout`,async(req,res)=>{const t=req.cookies[`${k}_refresh`];if(t)await Session.deleteOne({kind:k,tokenHash:hash(t)});for(const type of ['access','refresh'])res.clearCookie(`${k}_${type}`,options);res.json({success:true});});
router.get(`/${k}/session`,async(req,res)=>{const a=await findAccount('access',req.cookies?.[`${k}_access`],k);if(a)return res.json({success:true,data:publicAccount(a,k),refreshable:false});const refreshable=Boolean(await findAccount('refresh',req.cookies?.[`${k}_refresh`],k));res.json({success:true,data:null,refreshable});});
router.get(`/${k}/me`,requireAuth(k),(req,res)=>res.json({success:true,data:publicAccount(req.account,k)}));
router.patch(`/${k}/me`,requireAuth(k),async(req,res)=>{const data=parse(z.object({name:z.string().trim().min(2).max(100)}).strict(),req.body);req.account.name=data.name;await req.account.save();res.json({success:true,data:publicAccount(req.account,k)});});
}
export default router;
