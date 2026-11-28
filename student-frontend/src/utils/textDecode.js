// 文本文件解码：先按 UTF-8 严格解，撞到非法字节序列再回退 GBK。
// 判断依据是「UTF-8 能否合法翻译完」（fatal 模式遇非法字节直接抛错），
// 不是「看起来像不像乱码」——后者靠猜，会误判。
//
// 局限：极少数 GBK 字节恰好构成合法 UTF-8 序列时不会回退（记事本/VSCode 也会认错）；
// 中文 GBK 几乎必然含 UTF-8 查不到的组合，实际命中率很高。
//
// 零依赖：测试可直接 import 真跑（TextDecoder 在浏览器与 Node 均为内建）。
export function decodeTextBuffer(buffer) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch (_) {
    return new TextDecoder('gbk').decode(buffer)
  }
}
