import { useCallback, useRef, useState } from 'react';

export function useOperations() {
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);

  const execute = useCallback(async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
    if (busyRef.current) throw new Error('请等待当前操作完成。');
    busyRef.current = name;
    setBusy(name);
    try {
      return await fn();
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  }, []);

  return { busy, execute };
}
