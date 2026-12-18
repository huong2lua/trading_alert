// Đường trung bình dùng chung cho các chỉ báo. Nhận mảng số (cũ -> mới), trả mảng cùng độ dài,
// null ở những vị trí chưa đủ dữ liệu. Nguồn được phép có null ở đầu chuỗi (vd RSI chưa đủ nến).

// EMA seed bằng SMA của len giá trị hợp lệ đầu tiên, giống ta.ema của Pine (kể cả khi nguồn có na ở đầu)
export function ema(values, len) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (len + 1);
  let prev = null;
  let sum = 0;
  let count = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) continue;
    if (prev === null) {
      sum += v;
      if (++count < len) continue;
      prev = sum / len;
    } else {
      prev = v * k + prev * (1 - k);
    }
    out[i] = prev;
  }
  return out;
}

// WMA trọng số 1..len (nến mới nhất nặng nhất), giống ta.wma của Pine: cửa sổ còn null => null
export function wma(values, len) {
  const out = new Array(values.length).fill(null);
  const denom = (len * (len + 1)) / 2;
  for (let i = len - 1; i < values.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = 0; j < len; j++) {
      const v = values[i - len + 1 + j];
      if (v === null) {
        ok = false;
        break;
      }
      sum += v * (j + 1);
    }
    if (ok) out[i] = sum / denom;
  }
  return out;
}
