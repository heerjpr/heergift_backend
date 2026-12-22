import orders from './orders.js';
import shopping from './shopping.js';
import catalog from './catalog.js';
import auth from './auth.js';
import contact from './contact.js';
import { Router } from 'express';
import { health } from '../controllers/health.controller.js';
import { Order } from '../models/index.js';
import {
  cancelPendingCashfreeOrder,
  confirmPaidOrder,
  isCashfreeConfigured,
  verifyCashfreeWebhookSignature
} from '../services/cashfree.service.js';
const router = Router();
router.use("/auth",auth);
router.use(shopping);
router.use(orders);
router.use(catalog);
router.use(contact);
router.get('/', (req,res)=>res.json({success:true,message:'Heergift Collection API',version:'v1'}));
router.get('/health',health);
router.get('/payments/cashfree/config',(req,res)=>res.json({success:true,data:isCashfreeConfigured()}));
router.post('/payments/cashfree/webhook',async(req,res)=>{
  const signature=req.get('x-webhook-signature');
  const timestamp=req.get('x-webhook-timestamp');
  if(!verifyCashfreeWebhookSignature(req.rawBody,signature,timestamp)){
    return res.status(400).json({success:false,message:'Invalid webhook signature'});
  }
  const type=req.body?.type;
  const orderId=req.body?.data?.order?.order_id;
  const payment=req.body?.data?.payment;
  if(orderId&&await Order.exists({orderNumber:orderId,paymentMethod:'cashfree'})){
    if(type==='PAYMENT_SUCCESS_WEBHOOK'||payment?.payment_status==='SUCCESS'){
      const paidPaise=payment?.payment_amount!=null?Math.round(Number(payment.payment_amount)*100):undefined;
      await confirmPaidOrder(orderId,payment?.cf_payment_id,paidPaise);
    }else if(type==='PAYMENT_FAILED_WEBHOOK'||type==='PAYMENT_USER_DROPPED_WEBHOOK'){
      await cancelPendingCashfreeOrder(orderId);
    }
  }
  res.json({success:true});
});
export default router;
