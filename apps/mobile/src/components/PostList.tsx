import { useCallback, type ReactElement } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';
import type { PostView } from '@app/types';
import { errorMessage } from '../lib/api';
import { flatten, usePaged } from '../lib/queries';
import { space, useTheme } from '../theme';
import { PostCard } from './PostCard';
import { EmptyState, ErrorView, LoadingView, type IconName } from './ui';

/** An infinitely scrolling, pull-to-refresh list of posts from any paged endpoint. */
export function PostList({
  queryKey,
  path,
  query,
  header,
  empty,
}: {
  queryKey: readonly unknown[];
  path: string;
  query?: Record<string, string | number>;
  header?: ReactElement;
  empty: { icon: IconName; title: string; body?: string; action?: ReactElement };
}) {
  const { colors } = useTheme();
  const feed = usePaged<PostView>(queryKey, path, query);
  const posts = flatten(feed.data);
  const renderItem = useCallback(({ item }: { item: PostView }) => <PostCard post={item} />, []);

  return (
    <FlatList
      data={posts}
      keyExtractor={(post) => post.id}
      renderItem={renderItem}
      initialNumToRender={6}
      maxToRenderPerBatch={6}
      windowSize={9}
      removeClippedSubviews
      ListHeaderComponent={header}
      ListEmptyComponent={
        feed.isPending ? (
          <View style={{ paddingTop: space.xxl }}>
            <LoadingView />
          </View>
        ) : feed.isError ? (
          <ErrorView message={errorMessage(feed.error)} onRetry={() => void feed.refetch()} />
        ) : (
          <EmptyState {...empty} />
        )
      }
      ListFooterComponent={
        feed.isFetchingNextPage ? <ActivityIndicator style={{ margin: space.lg }} color={colors.text} /> : null
      }
      onEndReachedThreshold={0.4}
      onEndReached={() => {
        if (feed.hasNextPage && !feed.isFetchingNextPage) void feed.fetchNextPage();
      }}
      refreshControl={
        <RefreshControl
          refreshing={feed.isRefetching && !feed.isFetchingNextPage}
          onRefresh={() => void feed.refetch()}
          tintColor={colors.text}
          colors={[colors.text]}
        />
      }
      contentContainerStyle={{ paddingBottom: 96, flexGrow: 1 }}
    />
  );
}
