import { useEffect, useState } from 'react';
import { post } from '../api';
import { navigate } from '../router';
import { Icon, Spinner } from '../components/ui';

export function JoinPage({ token }: { token: string }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    post<{ id: string }>(`/api/join/${token}`)
      .then(({ id }) => navigate(`/project/${id}`, true))
      .catch((e) => setError(e.message));
  }, [token]);
  return (
    <div className="center-page">
      {error ? (
        <div className="empty">
          <Icon name="link" size={34} />
          <b>This invite link did not work</b>
          <p>{error}</p>
          <button onClick={() => navigate('/')}>Go to your projects</button>
        </div>
      ) : (
        <Spinner size={22} />
      )}
    </div>
  );
}
