/**
 * Decode the default canonical `xxd <file>` format, including contiguous offsets and the ASCII
 * column. The first non-xxd line terminates the dump so a provably read-only compound may append
 * status output. Anything malformed before that boundary fails closed.
 */
export function decodeXxd(output: string): string | null {
  const chunks: Buffer[] = [];
  let byteLength = 0;
  for (const line of output.split('\n')) {
    const match = line.match(/^([0-9a-f]{8}):/iu);
    if (!match) return chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : null;
    if (Number.parseInt(match[1] ?? '', 16) !== byteLength) return null;
    if (line.length < 51 || line[8] !== ':' || line[9] !== ' ' || line.slice(49, 51) !== '  ') {
      return null;
    }
    const hexField = line.slice(10, 49).trim();
    const groups = hexField.split(' ');
    if (
      groups.length === 0 ||
      groups.some((group, index) => {
        const expectedLength = index === groups.length - 1 ? [2, 4] : [4];
        return !expectedLength.includes(group.length) || !/^[0-9a-f]+$/iu.test(group);
      })
    ) {
      return null;
    }
    const bytes = Buffer.from(groups.join(''), 'hex');
    if (bytes.length === 0 || bytes.length > 16) return null;
    const expectedAscii = [...bytes]
      .map((byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.'))
      .join('');
    if (line.slice(51) !== expectedAscii) return null;
    chunks.push(bytes);
    byteLength += bytes.length;
  }
  return chunks.length > 0 ? Buffer.concat(chunks).toString('utf8') : null;
}
