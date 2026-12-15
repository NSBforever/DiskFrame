import React from 'react'
import { CircleHelp, Coffee, ExternalLink, Heart, Info } from 'lucide-react'
import diskframeIcon from '../assets/diskframe-icon.png'
import { SettingsCard, SettingRow, SettingsFacts } from './SettingsCard'
import './AboutConnect.css'

/**
 * Compact footer-style card: what the app is, where to get help, where to
 * find it online. Only links whose destination is real - the GitHub link is
 * the project's own remote, read at build time, never a guess - so there is
 * nothing here that resolves to a page that does not exist.
 */
export interface AboutConnectProps {
  version: string | null
  /** Short git commit the running build was made from, for telling two installs
   *  with the same version apart. 'unknown' for a build made outside git. */
  buildCommit: string | null
}

const REPO_URL = 'https://github.com/NSBforever/DiskFrame-releases'
const COFFEE_URL = 'https://buymeacoffee.com/nsbforever'

/** Settings > Support: a link to the developer's Buy Me a Coffee page. */
export function SupportCard(): React.JSX.Element {
  return (
    <SettingsCard
      id="support"
      icon={<Coffee size={16} />}
      title="Support DiskFrame"
      description="DiskFrame is free, with no ads, made by one developer."
    >
      <SettingRow
        label="Buy me a coffee"
        hint="If DiskFrame saves you time, a coffee helps keep it going."
      >
        <a
          className="df-button about-link"
          href={COFFEE_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          <Coffee size={14} aria-hidden="true" />
          Buy me a coffee
          <ExternalLink size={11} className="about-link-ext" aria-hidden="true" />
        </a>
      </SettingRow>
    </SettingsCard>
  )
}

export default function AboutConnect({
  version,
  buildCommit
}: AboutConnectProps): React.JSX.Element {
  const commit = buildCommit && buildCommit !== 'unknown' ? buildCommit : null
  return (
    <SettingsCard
      id="about"
      icon={<Info size={16} />}
      title="About & Support"
      className="about-card"
    >
      <div className="about-masthead">
        <img src={diskframeIcon} alt="" className="about-logo" />
        <div className="about-identity">
          <div className="about-name">DiskFrame</div>
          <p className="about-description">
            Find and browse your photos, videos and documents across your drives.
          </p>
        </div>
      </div>

      <SettingsFacts
        facts={[
          { label: 'Version', value: version ?? 'Unknown' },
          { label: 'Commit', value: commit ?? 'Not recorded', mono: !!commit }
        ]}
      />

      <div className="about-links">
        <a
          className="df-button about-link"
          href={`${REPO_URL}/issues`}
          target="_blank"
          rel="noopener noreferrer"
        >
          <CircleHelp size={14} aria-hidden="true" />
          Report an Issue
          <ExternalLink size={11} className="about-link-ext" aria-hidden="true" />
        </a>
        <a
          className="df-button about-link"
          href={REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub
          <ExternalLink size={11} className="about-link-ext" aria-hidden="true" />
        </a>
      </div>

      <p className="about-credits">
        Place names: data from{' '}
        <a href="https://www.geonames.org/" target="_blank" rel="noopener noreferrer">
          GeoNames
        </a>
        , licensed under{' '}
        <a
          href="https://creativecommons.org/licenses/by/4.0/"
          target="_blank"
          rel="noopener noreferrer"
        >
          CC BY 4.0
        </a>
        . Map tiles &copy;{' '}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          OpenStreetMap
        </a>{' '}
        contributors.
      </p>

      <div className="about-footline">
        Made with <Heart size={11} className="about-heart" aria-hidden="true" /> by NSB.
      </div>
    </SettingsCard>
  )
}
