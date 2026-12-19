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
          background: 'linear-gradient(135deg, #00dc82 0%, #75edae 100%)',
        }}
      >
        <svg width="132" height="132" viewBox="0 0 64 64" fill="none">
          <path
            d="M15.5 28.5A17 17 0 0 1 26.5 16"
            stroke="#0a0a0a"
            strokeOpacity="0.3"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <path
            d="M48.5 35.5A17 17 0 0 1 37.5 48"
            stroke="#0a0a0a"
            strokeOpacity="0.3"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <path
            d="M36.5 11.5L19.5 34.5H31L27.5 52.5L44.5 29.5H33L36.5 11.5Z"
            fill="#171717"
            stroke="#171717"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    ),
    { ...size },
  );
}
