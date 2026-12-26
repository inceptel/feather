// Before asking the server for search results or corrections, skip likely
// credentials, URLs, paths and source code. This is a heuristic, not a way
// to guarantee that an excerpt is safe to share.
const sensitive = /(?:\b(?:password|passwd|passphrase|recovery phrase|seed phrase|private key|api.?key|secret|token|keyvault|bearer|auth code|login code|security code|credit card|routing number|social security|ssn|2fa|otp|verification code)\b|[@/\\=<>{}\[\]_\x60]|https?:|www\.|\b\w+\.(?:\w{2,})\b|\d{4}|[\p{L}\d-]{26}|[\p{L}]+\d+[\p{L}\d]+|(?:\d\D*){8})/iu
const program = /^(?:\s*[$#>]|[\w-]+:\s*$|\s*(?:git|npm|sudo|node|python3?|curl|chmod|export)\s)/im

export function prose(value:unknown,limit:number):value is string {
  return typeof value==='string' && value.length<=limit && !sensitive.test(value) && !program.test(value)
    && !/[\u0000-\u0008\u000b-\u001f]/.test(value)
}
