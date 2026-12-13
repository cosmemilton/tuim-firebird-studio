import { firebirdMetadataDownload, metadataDownloadError } from '@/server/firebird-metadata-download';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try { return await firebirdMetadataDownload(request); }
  catch (error) { return metadataDownloadError(error); }
}

