import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

// 1. Giả lập tầng DB: không cần MySQL thật
vi.mock('../src/db.js', () => ({ q: vi.fn(), pool: {} }));
import { q } from '../src/db.js';
import app from '../src/app.js';
import { sign } from '../src/auth.js';

// 2. Dữ liệu dùng chung
const token = sign({ id: 1, role: 'patient' });
const doctor = { id: 1, user_id: 5, name: 'BS A', fee: 200000, work_days: '1,2,3,4,5' }; // T2-T6
const valid = { doctor_id: 1, appt_date: '2026-12-14', appt_time: '08:00', reason: 'Đau đầu' }; // 14/12/2026 = thứ Hai

const post = (b, t = token) =>
  request(app).post('/api/appointments').set('Authorization', t ? 'Bearer ' + t : '').send(b);

beforeEach(() => {
  vi.useFakeTimers().setSystemTime(new Date('2026-12-08T05:00:00Z')); // 12:00 VN, thứ Hai 07/12
  q.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {}); // ẩn log lỗi mong đợi
});
afterEach(() => vi.useRealTimers());

// q() gọi theo thứ tự: [0] SELECT bác sĩ, [1] INSERT, [2][3] notify
const doctorFound = () => q.mockResolvedValueOnce([doctor]);

describe('POST /api/appointments - các đường đi độc lập', () => {
  it('TC1: bác sĩ không tồn tại -> 404', async () => {
    q.mockResolvedValueOnce([]);
    const r = await post({ ...valid, doctor_id: 9999 });
    expect(r.status).toBe(404);
    expect(q).toHaveBeenCalledTimes(1); // dừng ngay, không INSERT
  });

  it('TC2: sai định dạng ngày -> 400', async () => {
    doctorFound();
    const r = await post({ ...valid, appt_date: '14/12/2026' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Ngày khám không hợp lệ');
  });

  it('TC3: ngày quá khứ -> 400', async () => {
    doctorFound();
    const r = await post({ ...valid, appt_date: '2026-12-06' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Ngày khám không hợp lệ');
  });

  it('TC4: bác sĩ nghỉ (Chủ nhật 13/12) -> 400', async () => {
    doctorFound();
    const r = await post({ ...valid, appt_date: '2026-12-13' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Bác sĩ không làm việc vào thời điểm này');
  });

  it('TC5: giờ ngoài SLOTS -> 400', async () => {
    doctorFound();
    const r = await post({ ...valid, appt_time: '11:00' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Bác sĩ không làm việc vào thời điểm này');
  });

  it('TC6: lý do rỗng -> 400', async () => {
    doctorFound();
    const r = await post({ ...valid, reason: '   ' });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Vui lòng nhập lý do khám');
  });

  it('TC7: lý do 501 ký tự -> 400', async () => {
    doctorFound();
    const r = await post({ ...valid, reason: 'a'.repeat(501) });
    expect(r.status).toBe(400);
    expect(r.body.message).toBe('Lý do khám tối đa 500 ký tự');
  });

  it('TC8: đặt thành công -> 201, INSERT 1 lần, notify 2 lần', async () => {
    doctorFound();
    q.mockResolvedValueOnce({ insertId: 10 }).mockResolvedValue({});
    const r = await post(valid);
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ id: 10 });
    expect(q).toHaveBeenCalledTimes(4);
    expect(q.mock.calls[1][0]).toMatch(/INSERT INTO appointments/);
    expect(q.mock.calls[1][1]).toEqual([1, 1, '2026-12-14', '08:00', 'Đau đầu', 200000]);
    expect(q.mock.calls[2][0]).toMatch(/INSERT INTO notifications/);
    expect(q.mock.calls[2][1][0]).toBe(1);  // báo cho bệnh nhân
    expect(q.mock.calls[3][1][0]).toBe(5);  // báo cho bác sĩ
  });

  it('TC9: trùng khung giờ (ER_DUP_ENTRY) -> 409', async () => {
    doctorFound();
    q.mockRejectedValueOnce({ code: 'ER_DUP_ENTRY' });
    const r = await post(valid);
    expect(r.status).toBe(409);
    expect(r.body.message).toBe('Khung giờ này đã có người đặt');
  });

  it('TC10: lỗi DB khác -> 500', async () => {
    doctorFound();
    q.mockRejectedValueOnce(new Error('connection lost'));
    const r = await post(valid);
    expect(r.status).toBe(500);
  });
  
  

});

describe('Phân quyền auth("patient")', () => {
  it('TC11: không có token -> 401', async () => {
    const r = await post(valid, null);
    expect(r.status).toBe(401);
    expect(q).not.toHaveBeenCalled();
  });
  it('TC12: role doctor -> 403', async () => {
    const r = await post(valid, sign({ id: 5, role: 'doctor' }));
    expect(r.status).toBe(403);
  });
});

// Các test dưới đây dùng it.fails: test PASS khi code ĐANG có lỗi.
// Khi dev sửa lỗi, test sẽ đỏ -> đổi it.fails thành it.
describe('Lỗi nghi ngờ (phát hiện từ đọc code)', () => {
  it.fails('BUG1: 00:30 sáng thứ Ba 08/12 (giờ VN) không được cho đặt ngày 07/12', async () => {
    vi.setSystemTime(new Date('2026-12-07T17:30:00Z')); // = 00:30 ngày 08/12 giờ VN (UTC vẫn là 07/12)
    doctorFound(); q.mockResolvedValue({ insertId: 1 });
    const r = await post({ ...valid, appt_date: '2026-12-07' }); // 07/12 là thứ Hai, bác sĩ có làm
    expect(r.status).toBe(400);
  });

  it.fails('BUG2: đặt khung giờ đã qua trong ngày hôm nay phải bị từ chối', async () => {
    vi.setSystemTime(new Date('2026-12-07T09:00:00Z')); // 16:00 VN
    doctorFound(); q.mockResolvedValue({ insertId: 1 });
    const r = await post({ ...valid, appt_date: '2026-12-07', appt_time: '08:00' });
    expect(r.status).toBe(400);
  });

  it.fails('BUG3: reason không phải chuỗi phải trả 400 (hiện trả 500)', async () => {
    doctorFound();
    const r = await post({ ...valid, reason: 123 });
    expect(r.status).toBe(400);
  });
});
