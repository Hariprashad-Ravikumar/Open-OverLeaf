import { useEffect, useState } from 'react';
import { post } from '../api';
import { navigate } from '../router';
import { Spinner } from '../components/ui';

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
        <div className="card">
          <h2>Could not join</h2>
          <p>{error}</p>
          <a href="/">Back to projects</a>
        </div>
      ) : (
        <Spinner size={22} />
      )}
    </div>
  );
}
