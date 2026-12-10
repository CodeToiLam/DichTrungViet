/**
 * Standard NAPAS / EMVCo VietQR Payload Builder (CRC-16/CCITT-FALSE).
 * Produces a scannable VietQR payload string compatible with Vietnamese banking apps
 * without relying on third-party external image URLs.
 */

export interface VietQrParams {
  bankBin: string;      // 6-digit NAPAS BIN, e.g. "970422" (MB), "970436" (VCB), "970407" (TCB)
  accountNo: string;    // Recipient bank account number
  amountVnd: number;    // Amount in VND (integer)
  memo: string;         // Transfer content / order code (e.g. "VL8F4K2A9P")
}

function tlv(id: string, value: string): string {
  const len = String(value.length).padStart(2, "0");
  return `${id}${len}${value}`;
}

export function crc16CcittFalse(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= (input.charCodeAt(i) & 0xff) << 8;
    for (let bit = 0; bit < 8; bit++) {
      if ((crc & 0x8000) !== 0) {
        crc = ((crc << 1) ^ 0x1021) & 0xffff;
      } else {
        crc = (crc << 1) & 0xffff;
      }
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export function buildVietQrPayload(params: VietQrParams): string {
  const bankBin = params.bankBin.replace(/\D/g, "").slice(0, 6);
  const accountNo = params.accountNo.replace(/[^A-Za-z0-9]/g, "").slice(0, 19);
  const amountStr = String(Math.max(0, Math.round(params.amountVnd)));
  const cleanMemo = params.memo
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ]/g, "")
    .trim()
    .slice(0, 50);

  // Field 38: Merchant Account Information (NAPAS VietQR)
  const beneficiary = tlv("00", bankBin) + tlv("01", accountNo);
  const napasAccountInfo =
    tlv("00", "A000000727") +
    tlv("01", beneficiary) +
    tlv("02", "QRIBFTTA"); // Transfer to bank account

  const additionalData = cleanMemo ? tlv("08", cleanMemo) : "";

  const payloadWithoutCrc =
    tlv("00", "01") + // Payload Format Indicator
    tlv("01", "12") + // Dynamic QR (12 = one-time with amount)
    tlv("38", napasAccountInfo) +
    tlv("53", "704") + // Currency: VND (ISO 4217)
    (Number(amountStr) > 0 ? tlv("54", amountStr) : "") +
    tlv("58", "VN") + // Country code
    (additionalData ? tlv("62", additionalData) : "") +
    "6304"; // CRC tag + length

  return payloadWithoutCrc + crc16CcittFalse(payloadWithoutCrc);
}
