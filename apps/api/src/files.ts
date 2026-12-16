// File storage lives in @attloc/db so the worker can remove files too (data erasure).
export { LocalFileStore, MemoryFileStore, S3FileStore, type FileStore } from '@attloc/db';
