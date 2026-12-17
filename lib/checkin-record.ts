// 本人確認の記録（/api/checkin-verify と /api/checkin-confirm で共用）。写真を名簿フォルダへ置き「本人確認」タブに 1 枚 1 行で書く。
import {
  appendSheetRows, claimStagedPhoto, ensurePassportFolder, nowJstString, sanitizeFilePart, StagedPhotoError, type Property,
} from "./guest-register.ts";
import { CHECKIN_SHEET_RANGE, buildCheckinRows, checkinPhotoBaseName, listCheckinPhotos, makeCheckinReceiptId, type CheckinInput, type CheckinVia } from "./checkin-verify.ts";
import { PHOTO_CLAIM_CONCURRENCY, mapLimit } from "./guest-register-limits.ts";

export type SaveCheckinResult = { ok: true; receiptId: string } | { ok: false; reason: "photoRead" | "photoUpload" | "record" };

/** periodDate（yyyy-mm-dd）は写真を置く報告期間フォルダを決める日付 */
export async function saveCheckin(input: CheckinInput, property: Property, via: CheckinVia, bookingNote: string, periodDate: string): Promise<SaveCheckinResult> {
  const receiptId = makeCheckinReceiptId();
  const receivedAt = nowJstString();
  const bookingLabel = `本人確認_${input.bookingRef || sanitizeFilePart(input.lastName || input.guests[0].name)}`;

  let photoLinks: string[];
  try {
    let folderId: string | undefined;
    try {
      folderId = await ensurePassportFolder(periodDate, property.name, bookingLabel);
    } catch (e) {
      console.error("[checkin-verify] folder ensure failed (fallback to root):", e);
    }
    photoLinks = await mapLimit(listCheckinPhotos(input), PHOTO_CLAIM_CONCURRENCY, (ref) =>
      claimStagedPhoto(ref.fileId, checkinPhotoBaseName(property.id, receiptId, ref), folderId),
    );
  } catch (e) {
    if (e instanceof StagedPhotoError) {
      console.error("[checkin-verify] staged photo rejected:", e.message);
      return { ok: false, reason: "photoRead" };
    }
    console.error("[checkin-verify] drive claim failed:", e);
    return { ok: false, reason: "photoUpload" };
  }

  try {
    // RAW: ゲスト入力（姓）を含むので数式として解釈させない
    await appendSheetRows(CHECKIN_SHEET_RANGE, buildCheckinRows(input, property, receiptId, photoLinks, receivedAt, via, bookingNote), "RAW");
  } catch (e) {
    console.error("[checkin-verify] sheets append failed:", e);
    return { ok: false, reason: "record" };
  }
  return { ok: true, receiptId };
}
