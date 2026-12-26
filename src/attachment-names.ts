const known = /\.(?:avif|bmp|gif|jpe?g|png|svg|webp|3gp|flac|m4a|mp3|ogg|wav|mkv|mov|mp4|ogv|webm|pdf|canvas)$/i;
const reserved = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[0-9¹²³])$/i;

export function attachmentNameParts(name: string) {
  const suffix = /(?:\.board\.svg|\.[a-z0-9]+)$/i.exec(name)?.[0] ?? '';
  return { stem: suffix ? name.slice(0, -suffix.length) : name, suffix };
}

export function namedAttachment(input: string, original: string): { name: string } | { error: string } {
  const { suffix } = attachmentNameParts(original);
  let stem = input.trim();
  const given = known.exec(stem)?.[0] ?? '';
  if (suffix && stem.toLowerCase().endsWith(suffix.toLowerCase())) stem = stem.slice(0, -suffix.length);
  else if (given && suffix) return { error: `Keep the ${suffix} extension; changing it won’t convert the file.` };
  if (!stem || stem.startsWith('.') || stem.endsWith('.') || stem !== stem.trim() || /[/\\:<>"|?*\p{Cc}]/u.test(stem)) {
    return { error: 'Enter a filename without slashes, reserved punctuation, or leading or trailing dots.' };
  }
  if (reserved.test(stem.split('.')[0].trimEnd())) return { error: 'That filename is reserved by the operating system.' };
  if (new TextEncoder().encode(stem).length > 210) return { error: 'Choose a shorter filename.' };
  return { name: stem + suffix };
}
