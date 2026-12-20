import mongoose from 'mongoose';
const schema = new mongoose.Schema({ accountId:{type:mongoose.Schema.Types.ObjectId,required:true}, kind:{type:String,enum:['customer','admin'],required:true}, tokenHash:{type:String,required:true,unique:true}, expiresAt:{type:Date,required:true,index:{expires:0}} },{timestamps:true});
export default mongoose.model('Session',schema);
