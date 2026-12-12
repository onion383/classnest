// =========================================================================
// albumOps.js —— 班级相册文件操作共享模块
//
// 撤销/重做需要把「删除照片」的文件真正搬回原路径。系统回收站无法编程还原，
// 因此建立应用内回收站目录（dataDir/album-trash），删除照片时文件按确定性的
// 命名（{photoId}_{原名}）移入；撤销时再按同一规则从回收站移回原路径。
// 供 routes/album.js 与 routes/undo.js 共用，避免文件操作逻辑重复。
//
// 缩略图恢复说明：缩略图路径按库隔离，固定为 {THUMB_DIR}/{slug}/{photoId}.jpg
// （各库的 album_photos.id 都从 1 开始自增，若不按库隔离会互相覆盖导致串图），
// 删除后可删文件。恢复照片索引后 thumb_path 置空，routes/album.js 的 /thumb
// 接口会自动按需重建，因此这里不复制缩略图生成逻辑。
// =========================================================================

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const dbManager = require('./dbManager/dbManager');
const albumThumbs = require('./albumThumbs');

const THUMB_DIR = dbManager.thumbsDir;
const TRASH_DIR = dbManager.trashDir;
try { fs.mkdirSync(TRASH_DIR, { recursive: true }); } catch (_) {} // best-effort: 回收站目录建不起来时后续写入会再报错

// 照片归档到回收站的确定性路径（按 id 命名保留原扩展名）。
// 必须按 slug 分桶：各库的 album_photos.id 都从 1 自增，两班同 id + 同名照片归档到
// 同一个全局路径会互相覆盖（后删的把先删的原文件冲掉，撤销再也还原不了）。
// slug 取当前请求的库上下文 —— 删除时与 undo 执行时都在同一个班，算出的路径一致。
function trashPathFor(photo) {
  const base = photo && photo.id != null ? `${photo.id}_` : '';
  const name = (photo && photo.file_name) || 'file';
  const slug = String(dbManager.currentSlug() || '');
  // 与读取侧 retentionStore.bucketDir 同一套目录函数与 slug 白名单（V11.2-02）：
  // 写侧此前自带 .replace(/[^\w@-]/g,'') 剔字符，读侧走 safeSlug 非法拒入——两套实现，
  // 规则漂移时写侧落桶、读侧拒收，归档在空间管理里消失。统一走 trashDirFor → safeSlug。
  // 非法 slug 直接抛（读侧吞成 null 当空桶），不静默落到别的桶。
  return slug
    ? path.join(dbManager.trashDirFor(slug), base + name)
    : path.join(TRASH_DIR, base + name);
}

// 旧版归档（无 slug 分桶）的兼容路径：升级前删的照片在撤销时可能还在旧位置。
function legacyTrashPathFor(photo) {
  const base = photo && photo.id != null ? `${photo.id}_` : '';
  const name = (photo && photo.file_name) || 'file';
  return path.join(TRASH_DIR, base + name);
}

// 删除照片：把源文件移入应用内回收站（可还原）。
// rename 跨设备（源在 D:、回收站在 C:）会抛 EXDEV，退化为「复制后删除原文件」。
async function moveToTrash(photo) {
  if (!photo || !photo.file_path) return false;
  const dest = trashPathFor(photo);
  if (!fs.existsSync(photo.file_path)) return false;
  await fsp.rm(dest, { force: true }); // 清掉同名旧归档，避免 rename 冲突
  await fsp.mkdir(path.dirname(dest), { recursive: true });
  try {
    await fsp.rename(photo.file_path, dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    await fsp.copyFile(photo.file_path, dest);
    await fsp.unlink(photo.file_path);
  }
  return true;
}

// 撤销删除照片：把文件从回收站搬回原路径。原目录若不存在则创建（同样兼容跨设备）。
async function restoreToOriginal(photo) {
  if (!photo || !photo.file_path) return false;
  let src = trashPathFor(photo);
  // 兼容升级前没有 slug 分桶的归档：新路径找不到时退回旧的全局路径。
  if (!fs.existsSync(src)) {
    const legacy = legacyTrashPathFor(photo);
    if (fs.existsSync(legacy)) src = legacy;
  }
  if (!fs.existsSync(src)) return false;
  // 目标路径已有文件时绝不覆盖（DS-03）：rename 在 POSIX 上会静默替换目标，
  // 原位置那份同名文件（用户自己放的、或另一路并发已搬回的）会当场消失且无法找回。
  // 这种情形说明「原位置已经有东西」，按恢复失败返回 false，保留回收站副本——
  // 调用方语义不变：undo 侧会经 originalFileExists 认出文件已归位并补索引（V11-P-02）。
  if (fs.existsSync(photo.file_path)) {
    console.warn('[albumOps] 原路径已有同名文件，跳过恢复以免覆盖:', photo.file_path);
    return false;
  }
  await fsp.mkdir(path.dirname(photo.file_path), { recursive: true });
  try {
    await fsp.rename(src, photo.file_path);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    // 跨设备复制同样不允许覆盖：CHECK_EXCL 让「检查后到复制前」的竞态也以失败告终，
    // 而不是把并发出现的目标文件冲掉。
    await fsp.copyFile(src, photo.file_path, fs.constants.COPYFILE_EXCL);
    await fsp.unlink(src);
  }
  return true;
}

// 文件是否已回到原位。撤销补偿失败会留下「文件已归位、索引没插上」的半状态，
// 执行器重试时要能认出它并直接补索引，而不是报「文件不在回收站」（V11-P-02）。
function originalFileExists(photo) {
  return !!(photo && photo.file_path && fs.existsSync(photo.file_path));
}

// 读源文件时发现「索引还在、文件却不在」的半状态：删除走到 moveToTrash、
// 还没走到 deletePhotoRow 就被强杀。归档名带照片 id + 原名，能精确认出是哪张，
// 所以读路径可以安全地把它搬回原位。
// 只补偿、不写库：索引本来就指向这个文件，搬回后两边自然一致。
// 没有归档（用户自己挪走文件、外接盘没挂载）就返回 null，由调用方照旧报 404。
// 末尾无条件再 stat 一次：并发读时另一个请求可能已搬回，直接认现成的结果。
async function statOrRestore(photo) {
  if (!photo || !photo.file_path) return null
  try {
    return await fsp.stat(photo.file_path)
  } catch (_) { /* best-effort: 源文件不在，往下试回收站 */ }
  try {
    await restoreToOriginal(photo)
  } catch (_) { /* best-effort: 搬回失败也再 stat 一次，可能已被并发请求搬回 */ }
  try {
    return await fsp.stat(photo.file_path)
  } catch (_) { return null }
}

// 删除某照片的缩略图缓存（路径由 {slug}/{photoId}.jpg 确定）。文件不存在则忽略。
// 传入 slug 时（当前请求上下文可取）按库定位；不传则退化为清内存缓存，
// 磁盘文件由调用方在拿到 slug 后处理。
async function deleteThumb(photo, slug) {
  const id = photo && photo.id;
  if (id == null) return;
  const s = slug || dbManager.currentSlug();
  if (!s) { albumThumbs.forgetPhoto(s, id); return; }
  const tp = albumThumbs.thumbPathFor(s, id);
  albumThumbs.forgetPhoto(s, id);
  await fsp.unlink(tp).catch(() => {}); // best-effort: 索引已忘，缩略图清理失败可忽略
}

module.exports = { THUMB_DIR, TRASH_DIR, trashPathFor, legacyTrashPathFor, moveToTrash, restoreToOriginal, originalFileExists, statOrRestore, deleteThumb };