import 'dotenv/config';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import Admin from '../models/Admin.js';
const {MONGODB_URI,ADMIN_EMAIL,ADMIN_PASSWORD,ADMIN_NAME='Store Admin'}=process.env;
try{if(!MONGODB_URI||!ADMIN_EMAIL||!ADMIN_PASSWORD||ADMIN_PASSWORD.length<12||Buffer.byteLength(ADMIN_PASSWORD)>72)throw Error('Set MongoDB URI, admin email and a 12–72 byte password');await mongoose.connect(MONGODB_URI);await Admin.init();await Admin.create({name:ADMIN_NAME,email:ADMIN_EMAIL.trim().toLowerCase(),passwordHash:await bcrypt.hash(ADMIN_PASSWORD,12),role:'superadmin'});console.log('Admin created');}catch(e){console.error(e.code===11000?'Admin already exists':e.message);process.exitCode=1;}finally{await mongoose.disconnect();}
