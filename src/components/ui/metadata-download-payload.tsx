/** Use a native browser download so the application does not buffer SQL as a Blob. */
export function MetadataDownloadPayload({ value }: { value: string }) {
  return <input type="hidden" name="export" value={value} />;
}
