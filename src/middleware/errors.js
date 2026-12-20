export function notFound(req,res) { res.status(404).json({success:false,message:'Route not found'}); }
export function errorHandler(err,req,res,next) {
  if (res.headersSent) return next(err);
  const candidate = err.code === 11000 ? 409 : err.name === "ValidationError" ? 400 : err.statusCode ?? err.status;
  const status = Number.isInteger(candidate) && candidate >= 400 && candidate <= 599 ? candidate : 500;
  if (status >= 500) console.error('Request failed:', err.name);
  res.status(status).json({success:false,message:status >= 500 ? 'Internal server error' : (err.type === 'entity.parse.failed' ? 'Invalid JSON' : err.message)});
}
