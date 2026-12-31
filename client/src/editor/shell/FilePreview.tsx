import { Icon } from '../../components/ui';
import { useFile } from '../../live';

/** A file that is not text: a picture, a PDF, or a way to download it. */
export function FilePreview({ projectId, path }: { projectId: string; path: string }) {
  const url = `/api/projects/${projectId}/raw?path=${encodeURIComponent(path)}`;
  const src = useFile(/\.(png|jpe?g|gif|webp|pdf)$/i.test(path) ? url : null);
  if (/\.(png|jpe?g|gif|webp)$/i.test(path)) return <div className="file-preview">{src && <img src={src} alt={path} />}</div>;
  if (/\.pdf$/i.test(path)) return <div className="file-preview">{src && <iframe title={path} src={src} />}</div>;
  return (
    <div className="file-preview">
      <div className="empty">
        <Icon name="file" size={34} />
        <b>{path.split('/').pop()}</b>
        <p>This is not a text file, so it does not open here.</p>
        <a href={`${url}&download=1`}>Download it</a>
      </div>
    </div>
  );
}
