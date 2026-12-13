// Mã lỗi công khai của Exness Trader API (PublicApiErrorCode trong src/docs/trading.public.yaml) -> tiếng Việt.
// Dùng chung server (kết quả lệnh, thông báo) và trình duyệt
export const ERRORS = {
  1: 'Hệ thống giao dịch đang quá tải, thử lại sau',
  2: 'Hệ thống giao dịch tạm thời không khả dụng',
  3: 'Lỗi nội bộ của hệ thống giao dịch',
  1000: 'API key không hợp lệ',
  1001: 'Chữ ký request không hợp lệ (kiểm tra private key và giờ máy chủ)',
  1002: 'API key không có quyền thực hiện thao tác này',
  2000: 'Không tìm thấy tài khoản',
  2001: 'Tài khoản đã bị vô hiệu hoá',
  2002: 'Tài khoản chỉ được đóng lệnh',
  3000: 'Yêu cầu không hợp lệ',
  3001: 'Tham số không hợp lệ',
  3002: 'Giá không hợp lệ',
  3003: 'Khung thời gian không hợp lệ',
  3004: 'Khoảng thời gian không hợp lệ',
  3005: 'Số lượng yêu cầu không hợp lệ',
  3006: 'Giới hạn số dòng không hợp lệ',
  3007: 'Con trỏ phân trang không hợp lệ',
  3008: 'Loại giá không hợp lệ',
  3009: 'Kết hợp bộ lọc không hợp lệ',
  3010: 'Định dạng request không được hỗ trợ',
  3011: 'Phương thức không được phép',
  3012: 'Không tìm thấy lệnh',
  3013: 'Không tìm thấy vị thế',
  3014: 'Không tìm thấy thao tác',
  3015: 'Gửi quá nhanh, vượt giới hạn tần suất',
  4000: 'Không tìm thấy mã giao dịch',
  4001: 'Mã này đang tắt giao dịch',
  4002: 'Mã này chỉ được đóng lệnh',
  4003: 'Thị trường đang đóng cửa',
  4004: 'Không có báo giá',
  5000: 'Khối lượng không hợp lệ',
  5001: 'Khối lượng nhỏ hơn mức tối thiểu',
  5002: 'Khối lượng vượt mức tối đa',
  5003: 'Khối lượng sai bước lot',
  5004: 'Khối lượng còn lại sau khi đóng không hợp lệ',
  5005: 'Mức giá, SL hoặc TP không hợp lệ (sai phía hoặc quá sát giá)',
  5006: 'Không đủ ký quỹ',
  5007: 'Mức ký quỹ quá thấp',
  5008: 'Thao tác bị hạn chế',
  5009: 'Quá nhiều lệnh chờ',
  5010: 'Quá nhiều vị thế đang mở',
  6000: 'Giá đã thay đổi (requote), thử lại',
  6001: 'Lệnh bị từ chối khi khớp',
};

// Câu tiếng Việt cho mã lỗi; mã lạ thì kèm thông điệp gốc
export function viError(code, message) {
  const vi = ERRORS[code];
  if (vi) return vi;
  if (code != null) return `Lỗi ${code}${message ? ` (${message})` : ''}`;
  return message || 'Lỗi không rõ';
}
