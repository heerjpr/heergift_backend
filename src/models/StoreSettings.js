import mongoose from 'mongoose';
const { Schema } = mongoose;
const ref = (model, required = true) => ({ type: Schema.Types.ObjectId, ref: model, required });
const str = (required = true) => ({ type: String, trim: true, required });
const money = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const count = { type: Number, required: true, min: 0, validate: Number.isSafeInteger };
const status = (values, initial) => ({ type: String, enum: values, default: initial });
const slug = { type: String, required: true, trim: true, lowercase: true, unique: true, match: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ };
const address = new Schema({ name: str(), phone: str(), line1: str(), line2: str(false), city: str(), state: str(), postalCode: str(), country: {type:String, default:'IN'} }, {_id:false});
const image = new Schema({ url: str(), publicId: str(false), alt: str(false) }, {_id:false});
const item = new Schema({ product: ref('Product'), variant: ref('Variant', false), quantity: {...count,min:1}, customization: {message:{type:String,maxlength:500}, recipientName:str(false), selections:[{product:ref('Product'),quantity:{...count,min:1}}]} }, {_id:false});
const schema = new Schema({key:{type:String,enum:['store'],default:'store',unique:true}, name:{type:String,default:'Heergift Collection'}, email:str(false), phone:str(false), shippingFee:{...money,default:0}, freeShippingThreshold:{...money,required:false}, policies:{privacy:String,terms:String,shippingReturn:String}, homepage:{type:Schema.Types.Mixed,default:()=>({})}}, {timestamps:true});

export default mongoose.models.StoreSettings || mongoose.model('StoreSettings', schema);
