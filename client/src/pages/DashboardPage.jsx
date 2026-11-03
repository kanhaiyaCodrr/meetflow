import { Badge, Field, Panel } from '../components/ui/Panel';
import { Icon } from '../components/ui/Icon';
import { JoinMeetingCard } from '../components/dashboard/JoinMeetingCard';
import { NewMeetingCard } from '../components/dashboard/NewMeetingCard';
import { RecentMeetings } from '../components/dashboard/RecentMeetings';
import { meetingService } from '../services/meetingService';
import { useApiResource } from '../hooks/useApiResource';
import { useAuth } from '../hooks/useAuth';
import { formatDateTime } from '../utils/format';
import { initialsFromName } from '../utils/displayName';

/**
 * The signed-in home screen: start a meeting, join with a code, see what you
 * hosted recently.
 *
 * The meeting list is fetched *here* rather than inside <RecentMeetings> so that
 * creating a meeting can refresh it — the two cards stay presentational and the
 * data ownership sits with the route that renders them.
 */
export function DashboardPage() {
  const { user } = useAuth();
  const meetings = useApiResource(meetingService.list);

  // One initials rule for the header chip, this greeting and the lobby avatar.
  const initials = initialsFromName(user?.name);

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center gap-4">
        <span className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-accent-soft text-[15px] font-semibold text-accent ring-1 ring-accent/30">
          {initials}
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-xl font-semibold tracking-tight">Welcome back, {user?.name?.split(' ')[0]}</h1>
          <p className="mt-0.5 truncate text-[13px] text-ink-muted">
            {meetings.isSuccess && meetings.data.length > 0
              ? `${meetings.data.length} meeting${meetings.data.length === 1 ? '' : 's'} so far`
              : 'No meetings yet — start one below.'}
          </p>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <NewMeetingCard onCreated={meetings.reload} />
        </div>
        <div className="lg:col-span-2">
          <JoinMeetingCard />
        </div>
      </div>

      <RecentMeetings
        meetings={meetings.data ?? []}
        isLoading={meetings.isLoading}
        isRefreshing={meetings.isRefreshing}
        isError={meetings.isError}
        error={meetings.error}
        reload={meetings.reload}
        // The empty state's button sends the user to the create form instead of
        // duplicating it below; focusing the input scrolls it into view on its own.
        onStart={() => document.getElementById('meeting-topic')?.focus()}
      />

      

      <Panel title="Your account" icon="user">
        <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Name">{user?.name}</Field>
          <Field label="Email" mono>
            {user?.email}
          </Field>


          <Field label="Last sign-in">{formatDateTime(user?.lastLoginAt)}</Field>
          <Field label="Member since">{formatDateTime(user?.createdAt)}</Field>
        </dl>


        {user?.avatarUrl ? (
          <p className="mt-4 flex items-center gap-2 text-[12.5px] text-ink-muted">
            <Badge tone="accent">
              <Icon name="check" size={12} /> profile photo set
            </Badge>
          </p>
        ) : null}
      </Panel>
    </div>
  );
}
