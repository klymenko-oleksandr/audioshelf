'use client';

import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Row } from '@/features/settings/components/row';
import { Switch } from '@/features/settings/components/switch';
import { canTellConnection } from '../client/browser';
import { getDownloads, useDownloads } from '../use-downloads';

const never = () => () => {};

/** The two download choices, on Settings and on Downloads. They belong to this device only. */
export function DownloadSettingsRows() {
  const t = useTranslations('settings.downloads');
  const { ready, settings } = useDownloads();
  // iPhones and Firefox do not tell Wi-Fi from mobile data: say so instead of promising.
  const canTell = useSyncExternalStore(never, canTellConnection, () => true);

  return (
    <>
      <Row title={t('wifiOnly')} hint={canTell ? t('wifiOnlyHint') : t('wifiOnlyUnknown')}>
        <Switch
          label={t('wifiOnly')}
          checked={canTell && settings.wifiOnly}
          disabled={!ready || !canTell}
          onChange={(value) => void getDownloads().setSetting('wifiOnly', value)}
        />
      </Row>
      <Row title={t('autoRemove')} hint={t('autoRemoveHint')}>
        <Switch
          label={t('autoRemove')}
          checked={settings.autoRemove}
          disabled={!ready}
          onChange={(value) => void getDownloads().setSetting('autoRemove', value)}
        />
      </Row>
    </>
  );
}
