import { useLocalSearchParams } from 'expo-router';
import { PostList } from '../../src/components/PostList';
import { Header, Screen } from '../../src/components/ui';
import { qk } from '../../src/lib/queries';

export default function HashtagScreen() {
  const { tag } = useLocalSearchParams<{ tag: string }>();
  return (
    <Screen>
      <Header back title={`#${tag}`} />
      <PostList
        queryKey={qk.hashtag(tag)}
        path={`/hashtags/${encodeURIComponent(tag)}/posts`}
        query={{ sort: 'recent' }}
        empty={{ icon: 'pricetag-outline', title: `No posts with #${tag} yet` }}
      />
    </Screen>
  );
}
