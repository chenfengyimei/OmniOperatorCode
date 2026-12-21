import type { PersonalProfile } from '@omnioperator/wb-contracts';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { key, type Request } from './channel.js';
import type { usePreferences } from './preferences.js';
import { describe, Icon } from './ui.js';

const storageKey = 'omnioperator.profile.v1';
const defaults: PersonalProfile = { revision: 0, nickname: 'OmniCode', avatar: 'initials', photo: '' };
const colors = {
  initials: ['默认', 'Default'],
  blue: ['蓝色', 'Blue'],
  violet: ['紫色', 'Violet'],
  green: ['绿色', 'Green'],
  orange: ['橙色', 'Orange'],
};
type Avatar = PersonalProfile['avatar'];
type Personal = ReturnType<typeof usePersonalProfile>;
const size = 96;

function browserProfile(): PersonalProfile {
  try {
    const record = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
    if (!record) return defaults;
    const name = typeof record.nickname === 'string' ? record.nickname.trim().slice(0, 32) : '';
    return {
      revision: 0,
      nickname: name && name !== '本机用户' ? name : defaults.nickname,
      avatar:
        typeof record.avatar === 'string' && Object.hasOwn(colors, record.avatar)
          ? record.avatar
          : defaults.avatar,
      photo:
        typeof record.photo === 'string' && /^[a-zA-Z0-9+/]{49152}$/.test(record.photo) ? record.photo : '',
    };
  } catch {
    return defaults;
  }
}

// The project view owns the edit, so dismissing Settings does not lose a
// nickname still being typed or a receipt still being checked.
export function usePersonalProfile(
  request: Request,
  shared: boolean,
  controls: ReturnType<typeof usePreferences>,
) {
  const [saved, replace] = useState(browserProfile);
  const [draft, setDraft] = useState<PersonalProfile>();
  const [loaded, ready] = useState(!shared);
  const [error, report] = useState('');
  const editing = useRef(false);
  const [epoch, check] = useState(0);
  const refresh = () => check((n) => n + 1);
  const readCurrent = useEffectEvent(async () => {
    if (document.hidden || editing.current || draft) return;
    const next = shared ? await request<PersonalProfile>({ action: 'personalProfile' }) : browserProfile();
    if (!editing.current && !draft) {
      replace((old) => (next.revision < old.revision ? old : next.revision ? next : browserProfile()));
      ready(true);
      report((problem) => (problem === 'UNAVAILABLE' ? '' : problem));
    }
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: checking a lost receipt or a conflict invalidates the cached view.
  useEffect(() => {
    const sync = () => void readCurrent().catch(() => report('UNAVAILABLE'));
    sync();
    document.addEventListener('visibilitychange', sync);
    if (!shared) window.addEventListener('storage', sync);
    return () => {
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('storage', sync);
    };
  }, [request, shared, controls.epoch, epoch]);
  const commit = useEffectEvent(async (update: PersonalProfile) => {
    if (editing.current || (shared && controls.busy)) return;
    editing.current = true;
    const next = {
      ...update,
      nickname: update.nickname.trim() || defaults.nickname,
      revision: saved.revision,
    };
    try {
      if (shared) {
        const result = await controls.write({ action: 'setPersonalProfile', key: key(), ...next });
        if (result.revision !== saved.revision + 1) throw Error('CONFLICT');
        next.revision = result.revision;
      } else localStorage.setItem(storageKey, JSON.stringify(next));
      replace(next);
      setDraft((current) => (current === update ? undefined : current));
      report('');
    } catch (e) {
      setDraft(undefined);
      report(e instanceof Error ? e.message : 'UNAVAILABLE');
      refresh();
    } finally {
      editing.current = false;
    }
  });
  useEffect(() => {
    if (!draft || !loaded || (shared && controls.busy)) return;
    const timer = window.setTimeout(
      () => void commit(draft),
      draft.photo === saved.photo && draft.avatar === saved.avatar ? 350 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [draft, loaded, saved, shared, controls.busy]);
  const value = draft ?? saved;
  function change(fields: Partial<Pick<PersonalProfile, 'nickname' | 'avatar' | 'photo'>>) {
    setDraft((current) => ({ ...(current ?? saved), ...fields }));
  }
  return {
    value,
    change,
    error,
    loaded,
    saving: !!draft,
    shared,
    retry() {
      report('');
      refresh();
    },
  };
}

export function initials(nickname: string) {
  const names = nickname.trim().split(/\s+/);
  const name = names[0] || defaults.nickname;
  if (name === defaults.nickname && names.length === 1) return 'OC';
  return (
    names.length > 1
      ? Array.from(name)[0] + (Array.from(names.at(-1) ?? '')[0] ?? '')
      : Array.from(name).slice(0, 2).join('')
  ).toUpperCase();
}

function Photo({ data }: { data: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const context = ref.current?.getContext('2d');
    if (!context) return;
    const image = context.createImageData(size, size);
    const bytes = atob(data);
    for (let i = 0; i < bytes.length; i++) image.data[i] = bytes.charCodeAt(i);
    context.putImageData(image, 0, 0);
  }, [data]);
  return <canvas width={size} height={size} ref={ref} />;
}

export function AvatarMark({ profile, size = 34 }: { profile: PersonalProfile; size?: number }) {
  return (
    <span
      className={'profile-avatar avatar-' + profile.avatar}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {profile.photo ? <Photo data={profile.photo} /> : initials(profile.nickname)}
    </span>
  );
}

// Decode raster files only. Never put a user-provided URL into the page.
async function thumbnail(file: File) {
  if (file.size > 5 * 1024 * 1024) throw Error('size');
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const magic = String.fromCharCode(...header);
  if (
    !(
      (file.type === 'image/png' && magic.startsWith('\x89PNG\r\n\x1a\n')) ||
      (file.type === 'image/jpeg' && magic.startsWith('\xff\xd8\xff')) ||
      (file.type === 'image/webp' && magic.startsWith('RIFF') && magic.slice(8) === 'WEBP')
    )
  )
    throw Error('format');
  const source = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw Error('decode');
    const edge = Math.min(source.width, source.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(
      source,
      (source.width - edge) / 2,
      (source.height - edge) / 2,
      edge,
      edge,
      0,
      0,
      size,
      size,
    );
    return btoa(String.fromCharCode(...ctx.getImageData(0, 0, size, size).data));
  } finally {
    source.close();
  }
}

export function ProfileSettings({ en, personal }: { en: boolean; personal: Personal }) {
  const { value: profile, change } = personal;
  const file = useRef<HTMLInputElement>(null);
  // Keep the caret and spaces between words intact when an autosave completes.
  const [typedName, typeName] = useState<string>();
  const [problem, warn] = useState('');
  const [decoding, decode] = useState(false);
  async function select(image: File) {
    warn('');
    decode(true);
    try {
      change({ photo: await thumbnail(image) });
    } catch (e) {
      warn(e instanceof Error && e.message === 'size' ? 'size' : 'format');
    } finally {
      decode(false);
    }
  }
  const upload = profile.photo ? (en ? 'Change photo' : '更换头像') : en ? 'Upload photo' : '上传头像';
  return (
    <div className="settings-section personal-settings">
      <div className="settings-section-head">
        <h2>{en ? 'Personal information' : '个人信息'}</h2>
        <small role="status">
          {personal.saving
            ? en
              ? 'Saving…'
              : '正在保存…'
            : personal.shared
              ? en
                ? 'Saved on this computer'
                : '仅保存在本机'
              : en
                ? 'Saved in this browser'
                : '仅保存在当前浏览器'}
        </small>
      </div>
      <div className="settings-card settings-fields">
        <div className="photo-editor">
          <AvatarMark profile={profile} size={76} />
          <div>
            <input
              autoComplete="off"
              hidden
              ref={file}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={en ? 'Choose avatar file' : '选择头像文件'}
              onChange={(event) => {
                const input = event.currentTarget;
                const image = input.files?.[0];
                input.value = '';
                if (image) void select(image);
              }}
            />
            <div className="wrap">
              <button
                type="button"
                className="outline"
                disabled={!personal.loaded || decoding}
                onClick={() => file.current?.click()}
              >
                <Icon name="upload" size={15} />
                {upload}
              </button>
              {profile.photo && (
                <button
                  type="button"
                  disabled={!personal.loaded || decoding}
                  onClick={() => {
                    warn('');
                    change({ photo: '' });
                  }}
                >
                  {en ? 'Remove' : '移除头像'}
                </button>
              )}
            </div>
            <small>
              {en
                ? 'PNG, JPG or WebP up to 5 MB. Cropped to a square.'
                : 'PNG、JPG 或 WebP，最大 5 MB。自动居中裁成方形。'}
            </small>
          </div>
        </div>
        {problem && (
          <p className="warning" role="alert">
            {problem === 'size'
              ? en
                ? 'Choose an image up to 5 MB.'
                : '请选择不超过 5 MB 的图片。'
              : en
                ? 'Choose a valid PNG, JPG or WebP image.'
                : '无法读取图片，请选择有效的 PNG、JPG 或 WebP 文件。'}
          </p>
        )}
        <label className="settings-field">
          <span>{en ? 'Nickname' : '昵称'}</span>
          <input
            autoComplete="off"
            disabled={!personal.loaded}
            value={typedName ?? profile.nickname}
            maxLength={32}
            placeholder={defaults.nickname}
            onChange={(event) => {
              typeName(event.target.value);
              change({ nickname: event.target.value });
            }}
            onBlur={() => typeName(undefined)}
          />
        </label>
        <fieldset className="settings-field">
          <legend>{en ? 'Monogram backgrounds' : '文字头像背景'}</legend>
          <div className="avatar-choices">
            {(Object.keys(colors) as Avatar[]).map((avatar) => {
              const chosen = profile.avatar === avatar;
              const label = colors[avatar][en ? 1 : 0];
              return (
                <button
                  type="button"
                  key={avatar}
                  className={chosen ? 'selected' : ''}
                  disabled={!personal.loaded || decoding}
                  aria-label={label}
                  title={label}
                  aria-pressed={chosen}
                  onClick={() => change({ avatar })}
                >
                  <AvatarMark profile={{ ...profile, avatar, photo: '' }} size={38} />
                </button>
              );
            })}
          </div>
        </fieldset>
        {personal.error && (
          <p role="alert" className="warning">
            {describe(new Error(personal.error), en)}{' '}
            <button type="button" onClick={personal.retry}>
              {en ? 'Reload' : '重新读取'}
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
