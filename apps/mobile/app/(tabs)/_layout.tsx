import { Redirect, Tabs } from 'expo-router';
import { useQuery } from '@tanstack/react-query';
import Ionicons from '@expo/vector-icons/Ionicons';
import { LoadingView, type IconName } from '../../src/components/ui';
import { api } from '../../src/lib/api';
import { qk, useMe } from '../../src/lib/queries';
import { useTheme } from '../../src/theme';

/**
 * Bottom navigation: Home, Chat, Discover, Communities, Profile. Chat sits
 * directly beside Home because talking to classmates is the core of REAL.
 * Monochrome: the active tab is the filled icon in the text colour.
 */
const TABS: { name: string; title: string; icon: IconName; activeIcon: IconName }[] = [
  { name: 'home', title: 'Home', icon: 'home-outline', activeIcon: 'home' },
  { name: 'chat', title: 'Chat', icon: 'chatbubble-ellipses-outline', activeIcon: 'chatbubble-ellipses' },
  { name: 'discover', title: 'Discover', icon: 'compass-outline', activeIcon: 'compass' },
  { name: 'communities', title: 'Communities', icon: 'people-outline', activeIcon: 'people' },
  { name: 'profile', title: 'Profile', icon: 'person-circle-outline', activeIcon: 'person-circle' },
];

export default function TabsLayout() {
  const { colors } = useTheme();
  const me = useMe();
  const unread = useQuery({
    queryKey: qk.unreadMessages,
    queryFn: () => api.get<{ unread: number; requests: number }>('/conversations/unread-count'),
    enabled: !!me.data,
    refetchInterval: 30_000,
  });

  if (me.isPending) return <LoadingView />;
  if (!me.data) return <Redirect href="/welcome" />;
  if (me.data.campus && !me.data.campus.onboarded) return <Redirect href="/onboarding" />;

  const chatBadge = (unread.data?.unread ?? 0) + (unread.data?.requests ?? 0);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.text,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.bg, borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: 11, fontWeight: '700' },
      }}
    >
      {TABS.map((tab) => (
        <Tabs.Screen
          key={tab.name}
          name={tab.name}
          options={{
            title: tab.title,
            tabBarAccessibilityLabel: tab.name === 'chat' && chatBadge > 0 ? `Chat, ${chatBadge} unread` : tab.title,
            tabBarIcon: ({ color, size, focused }) => (
              <Ionicons name={focused ? tab.activeIcon : tab.icon} size={size} color={color} />
            ),
            tabBarBadge: tab.name === 'chat' && chatBadge > 0 ? (chatBadge > 99 ? '99+' : chatBadge) : undefined,
            tabBarBadgeStyle: { backgroundColor: colors.fill, color: colors.onFill, fontSize: 10, fontWeight: '800' },
          }}
        />
      ))}
    </Tabs>
  );
}
