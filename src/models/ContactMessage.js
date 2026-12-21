import mongoose from 'mongoose';
const { Schema } = mongoose;

const schema = new Schema(
  {
    name: { type: String, trim: true, required: true, minlength: 2, maxlength: 100 },
    email: {
      type: String,
      trim: true,
      lowercase: true,
      maxlength: 200,
      required: [
        function () {
          return !this.phone;
        },
        'Email or mobile number is required'
      ]
    },
    phone: { type: String, trim: true, maxlength: 20 },
    subject: { type: String, trim: true, required: true, maxlength: 120, default: 'General Inquiry' },
    orderNumber: { type: String, trim: true, maxlength: 100 },
    message: { type: String, trim: true, required: true, minlength: 10, maxlength: 2000 },
    status: { type: String, enum: ['new', 'in_progress', 'resolved'], default: 'new' }
  },
  { timestamps: true }
);

schema.index({ status: 1, createdAt: -1 });

export default mongoose.models.ContactMessage || mongoose.model('ContactMessage', schema);
