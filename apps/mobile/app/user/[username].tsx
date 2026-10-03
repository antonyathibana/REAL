import { useLocalSearchParams } from 'expo-router';
import { Profile } from '../../src/components/Profile';
import { Screen } from '../../src/components/ui';

export default function UserProfile() {
  const { username } = useLocalSearchParams<{ username: string }>();
  return (
    <Screen>
      <Profile username={username} back />
    </Screen>
  );
}
