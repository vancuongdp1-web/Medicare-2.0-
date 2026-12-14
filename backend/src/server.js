import app from './app.js';
process.on('unhandledRejection', e => console.error('Lỗi chưa xử lý (promise):', e));
process.on('uncaughtException', e => console.error('Lỗi chưa xử lý:', e));
app.listen(process.env.PORT || 4000, () => console.log('MediCare API: http://localhost:' + (process.env.PORT || 4000)));