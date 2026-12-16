import { ImageResponse } from 'next/og';

export const size = {
  width: 180,
  height: 180,
};

export const contentType = 'image/png';

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 42,
          background: 'linear-gradient(135deg, #b8f34a 0%, #7ef29d 100%)',
        }}
      >
        <svg width="132" height="132" viewBox="0 0 64 64" fill="none">
          <path
            d="M15.5 28.5A17 17 0 0 1 26.5 16"
            stroke="#081009"
            strokeOpacity="0.32"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <path
            d="M48.5 35.5A17 17 0 0 1 37.5 48"
            stroke="#081009"
            strokeOpacity="0.32"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <path
            d="M36.5 11.5L19.5 34.5H31L27.5 52.5L44.5 29.5H33L36.5 11.5Z"
            fill="#081009"
            stroke="#081009"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    ),
    { ...size },
  );
}
