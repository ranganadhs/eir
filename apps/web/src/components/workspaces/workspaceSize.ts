import { gigabytes } from "@t3tools/client-runtime/memory";

/** "1.9 GB", or megabytes for small folders; a dash where the size is not known. */
export function folderSize(bytes: number | null | undefined) {
  if (bytes === null || bytes === undefined) return "–";
  const mib = bytes / 1024 ** 2;
  return mib >= 100 ? `${gigabytes(bytes)} GB` : `${Math.ceil(mib)} MB`;
}
