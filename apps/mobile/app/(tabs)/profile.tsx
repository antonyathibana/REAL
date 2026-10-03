import { Profile } from '../../src/components/Profile';
import { LoadingView, Screen } from '../../src/components/ui';
import { useMe } from '../../src/lib/queries';

export default function MyProfile() {
  const me = useMe();
  return <Screen>{me.data ? <Profile username={me.data.username} /> : <LoadingView />}</Screen>;
}
