import { useEffect, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import type { HashtagView, Page, SearchResults, UserListItem } from '@app/types';
import { PostCard } from '../../src/components/PostCard';
import { UserRow } from '../../src/components/UserRow';
import { Body, EmptyState, ErrorView, Icon, LoadingView, Screen, SectionTitle } from '../../src/components/ui';
import { api, errorMessage } from '../../src/lib/api';
import { compactCount } from '../../src/lib/format';
import { qk } from '../../src/lib/queries';
import { radius, space, type, useTheme } from '../../src/theme';

/** Some list endpoints return an array, others a page. */
function asList<T>(data: T[] | Page<T> | undefined): T[] {
  if (!data) return [];
  return Array.isArray(data) ? data : data.items;
}

function useDebounced(value: string, ms = 350): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

function HashtagRow({ tag }: { tag: HashtagView }) {
  const { colors } = useTheme();
  return (
    <Pressable
      onPress={() => router.push({ pathname: '/hashtag/[tag]', params: { tag: tag.tag } })}
      style={({ pressed }) => [styles.tagRow, pressed && { backgroundColor: colors.surfaceMuted }]}
      accessibilityRole="button"
    >
      <View style={[styles.tagIcon, { backgroundColor: colors.surfaceMuted }]}>
        <Text style={{ color: colors.text, fontWeight: '800', fontSize: 17 }}>#</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.tagName, { color: colors.text }]}>#{tag.tag}</Text>
        <Text style={{ color: colors.textMuted, fontSize: 13 }}>
          {compactCount(tag.recentCount ?? tag.postCount)} {tag.recentCount !== undefined ? 'recent posts' : 'posts'}
        </Text>
      </View>
      <Icon name="chevron-forward" size={18} color={colors.textMuted} />
    </Pressable>
  );
}

function Browse() {
  const suggestions = useQuery({
    queryKey: qk.suggestions,
    queryFn: () => api.get<UserListItem[] | Page<UserListItem>>('/suggestions/users', { limit: 15 }),
  });
  const tags = useQuery({
    queryKey: qk.trendingTags,
    queryFn: () => api.get<HashtagView[] | Page<HashtagView>>('/hashtags/trending', { limit: 10 }),
  });
  const people = asList(suggestions.data);
  const trending = asList(tags.data);

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: space.xxl }}>
      <SectionTitle>People you may know</SectionTitle>
      {suggestions.isPending ? (
        <LoadingView />
      ) : suggestions.isError ? (
        <ErrorView message={errorMessage(suggestions.error)} onRetry={() => void suggestions.refetch()} />
      ) : people.length === 0 ? (
        <Body muted style={styles.inlineEmpty}>
          As more students from your college join, classmates from your batch, course and department appear here first.
        </Body>
      ) : (
        people.map((user) => <UserRow key={user.id} user={user} />)
      )}

      <SectionTitle>Trending on campus</SectionTitle>
      {tags.isPending ? (
        <LoadingView />
      ) : trending.length === 0 ? (
        <Body muted style={styles.inlineEmpty}>
          No hashtags are trending right now.
        </Body>
      ) : (
        trending.map((tag) => <HashtagRow key={tag.tag} tag={tag} />)
      )}
    </ScrollView>
  );
}

function Results({ q }: { q: string }) {
  const results = useQuery({
    queryKey: qk.search(q),
    queryFn: ({ signal }) => api.get<SearchResults>('/search', { q, type: 'all', limit: 10 }, signal),
  });
  if (results.isPending) return <LoadingView />;
  if (results.isError) return <ErrorView message={errorMessage(results.error)} onRetry={() => void results.refetch()} />;
  const { users, hashtags, posts } = results.data;
  if (!users.items.length && !hashtags.items.length && !posts.items.length) {
    return <EmptyState icon="search-outline" title={`No results for "${q}"`} body="Try a name, a username or a hashtag." />;
  }
  return (
    <FlatList
      data={posts.items}
      keyExtractor={(post) => post.id}
      renderItem={({ item }) => <PostCard post={item} />}
      keyboardShouldPersistTaps="handled"
      ListHeaderComponent={
        <View>
          {users.items.length ? <SectionTitle>People</SectionTitle> : null}
          {users.items.map((user) => (
            <UserRow key={user.id} user={user} />
          ))}
          {hashtags.items.length ? <SectionTitle>Hashtags</SectionTitle> : null}
          {hashtags.items.map((tag) => (
            <HashtagRow key={tag.tag} tag={tag} />
          ))}
          {posts.items.length ? <SectionTitle>Posts</SectionTitle> : null}
        </View>
      }
      contentContainerStyle={{ paddingBottom: space.xxl }}
    />
  );
}

export default function Discover() {
  const { colors } = useTheme();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());

  return (
    <Screen>
      <Text style={[type.display, styles.pageTitle, { color: colors.text }]} accessibilityRole="header">
        Discover
      </Text>
      <View style={styles.searchWrap}>
        <View style={[styles.search, { backgroundColor: colors.surfaceMuted }]}>
          <Icon name="search" size={18} color={colors.textMuted} />
          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="Search students, posts and #hashtags"
            selectionColor={colors.text}
            placeholderTextColor={colors.textMuted}
            style={[styles.searchInput, { color: colors.text }]}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
            accessibilityLabel="Search"
          />
          {text ? (
            <Pressable onPress={() => setText('')} accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8}>
              <Icon name="close-circle" size={18} color={colors.textMuted} />
            </Pressable>
          ) : null}
        </View>
      </View>
      {q ? <Results q={q} /> : <Browse />}
    </Screen>
  );
}

const styles = StyleSheet.create({
  pageTitle: { paddingHorizontal: space.lg, paddingTop: space.sm },
  searchWrap: { paddingHorizontal: space.lg, paddingVertical: space.sm },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, borderRadius: radius.pill, paddingHorizontal: space.md },
  searchInput: { flex: 1, height: 42, fontSize: 15 },
  inlineEmpty: { paddingHorizontal: space.lg, fontSize: 14 },
  tagRow: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingVertical: space.md },
  tagIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  tagName: { fontSize: 15, fontWeight: '700' },
});
