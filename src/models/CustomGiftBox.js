import mongoose from 'mongoose';
const { Schema } = mongoose;
const ref = (model, required = true) => ({ type: Schema.Types.ObjectId, ref: model, required });
const str = (required = true) => ({ type: String, trim: true, required });

const selectionSchema = new Schema({
  product: ref('Product'),
  variant: ref('Variant', false),
  name: str(false),
  quantity: { type: Number, required: true, min: 1, max: 20, validate: Number.isSafeInteger }
}, { _id: false });

const schema = new Schema({
  user: ref('User'),
  title: { type: String, trim: true, maxlength: 100, default: 'My Custom Gift Box' },
  occasion: { type: String, trim: true, maxlength: 60, default: 'Birthday' },
  baseProduct: ref('Product', false),
  baseVariant: ref('Variant', false),
  selections: { type: [selectionSchema], default: [] },
  recipientName: { type: String, trim: true, maxlength: 100, default: '' },
  message: { type: String, trim: true, maxlength: 500, default: '' }
}, { timestamps: true });

schema.index({ user: 1, createdAt: -1 });

export default mongoose.models.CustomGiftBox || mongoose.model('CustomGiftBox', schema);
