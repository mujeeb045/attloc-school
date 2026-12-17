import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/*
 * Where file bytes go. Production uses S3 Mumbai (S3_BUCKET set);
 * development and tests use a local folder. Bytes are already encrypted when they get here.
 */
export interface FileStore {
  put(key: string, bytes: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
  /** Remove for good (data erasure). Removing a missing file is not an error. */
  remove(key: string): Promise<void>;
}

export class LocalFileStore implements FileStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private path(key: string) {
    if (!/^[a-z0-9/-]+$/.test(key)) throw new Error('Bad storage key');
    return join(this.root, key);
  }

  async put(key: string, bytes: Buffer): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes, { flag: 'wx' });
  }

  get(key: string): Promise<Buffer> {
    return readFile(this.path(key));
  }

  async remove(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }
}

export class MemoryFileStore implements FileStore {
  readonly files = new Map<string, Buffer>();
  async put(key: string, bytes: Buffer) {
    this.files.set(key, bytes);
  }
  async get(key: string) {
    const b = this.files.get(key);
    if (!b) throw new Error('No such file');
    return b;
  }
  async remove(key: string) {
    this.files.delete(key);
  }
}

/**
 * Amazon S3 (Mumbai, ap-south-1). Credentials come from the server's AWS settings
 * (AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY, or the instance role). The bucket should
 * block public access; files are already encrypted with DATA_KEY before they arrive.
 */
export class S3FileStore implements FileStore {
  private readonly s3: S3Client;
  constructor(
    private readonly bucket: string,
    region = 'ap-south-1',
    client?: S3Client,
  ) {
    this.s3 = client ?? new S3Client({ region });
  }
  async put(key: string, bytes: Buffer): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: bytes,
        ContentType: 'application/octet-stream',
        // Never overwrite a stored file (same as the local store's 'wx').
        IfNoneMatch: '*',
        ServerSideEncryption: 'AES256',
      }),
    );
  }
  async get(key: string): Promise<Buffer> {
    const r = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async remove(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}
