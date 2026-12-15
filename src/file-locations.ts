import { joinPath, parentPath } from './vault-tree';

export type FileLocation = { mode: 'root' | 'specified' | 'current' | 'subfolder'; path: string; subfolder?: string };
export type TrashDestination = 'system' | 'vault';
export type FileLocations = { notes: FileLocation; attachments: FileLocation; trash: TrashDestination; archiveFolder: string };

function readLocation(value: unknown, allowSubfolder: boolean): FileLocation {
  const { mode, path, subfolder } = (value ?? {}) as Partial<FileLocation>;
  return {
    mode: mode === 'specified' || mode === 'current' || (allowSubfolder && mode === 'subfolder') ? mode : 'root',
    path: typeof path === 'string' ? path : '',
    ...(allowSubfolder && typeof subfolder === 'string' ? { subfolder } : {}),
  };
}

export function readFileLocations(storageKey: string): FileLocations {
  try {
    const saved = JSON.parse(localStorage.getItem(`${storageKey}.file-locations`) ?? '{}') as Partial<FileLocations> | null;
    return {
      notes: readLocation(saved?.notes, false), attachments: readLocation(saved?.attachments, true),
      trash: saved?.trash === 'vault' ? 'vault' : 'system', archiveFolder: typeof saved?.archiveFolder === 'string' ? saved.archiveFolder : '',
    };
  } catch {
    return { notes: readLocation(null, false), attachments: readLocation(null, true), trash: 'system', archiveFolder: '' };
  }
}

export function storeFileLocations(storageKey: string, locations: FileLocations) {
  try { localStorage.setItem(`${storageKey}.file-locations`, JSON.stringify(locations)); }
  catch { /* The preferences still apply for this session. */ }
}

/** Resolve to a vault-relative folder. Native code validates it before writing. */
export function destinationFolder(location: FileLocation, currentPath?: string): string {
  const current = currentPath ? parentPath(currentPath) : '';
  // Don't turn an absolute or otherwise invalid path into a valid relative one.
  const path = (location.mode === 'subfolder' ? location.subfolder ?? '' : location.path).trim().replace(/([^/])\/+$/, '$1');
  switch (location.mode) {
    case 'specified': return path;
    case 'current': return current;
    case 'subfolder': return path ? joinPath(current, path) : current;
    default: return '';
  }
}
