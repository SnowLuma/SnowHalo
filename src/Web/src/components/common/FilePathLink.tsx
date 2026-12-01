import { useEffect, useState } from 'react';
import { send } from '../../bridge';

interface Props {
  path: string;
  title?: string;
}

export function FilePathLink({ path, title }: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  return (
    <>
      <button
        type="button"
        className="path-link"
        title={title ?? `${path}（右键或点击可在资源管理器中打开）`}
        onClick={() => void send('open-in-explorer', { path })}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ x: Math.min(e.clientX, window.innerWidth - 170), y: Math.min(e.clientY, window.innerHeight - 76) });
        }}
      >
        {path}
      </button>

      {menu && (
        <div
          className="ctx-menu"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              void send('open-in-explorer', { path });
            }}
          >
            在资源管理器中打开
          </button>
          <button
            type="button"
            onClick={() => {
              setMenu(null);
              void navigator.clipboard.writeText(path);
            }}
          >
            复制路径
          </button>
        </div>
      )}
    </>
  );
}
