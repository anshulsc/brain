import { describe, expect, it } from 'vitest';
import { embeddedJson, readPlaylist, readVideo, youtubeTarget } from './youtube.js';

describe('youtubeTarget', () => {
  it.each([
    ['https://www.youtube.com/playlist?list=PLabc_123-xyz', 'playlist', 'PLabc_123-xyz'],
    ['https://m.youtube.com/playlist?list=PLabc_123-xyz&si=zz', 'playlist', 'PLabc_123-xyz'],
    ['https://www.youtube.com/watch?v=aircAruvnKk&list=PLabc_123-xyz', 'video', 'aircAruvnKk'],
    ['https://youtu.be/aircAruvnKk?t=10', 'video', 'aircAruvnKk'],
    ['https://www.youtube.com/shorts/aircAruvnKk', 'video', 'aircAruvnKk'],
  ])('reads %s', (address, kind, id) => {
    expect(youtubeTarget(address)).toMatchObject({ kind, id });
  });

  it.each(['https://example.com/watch?v=aircAruvnKk', 'https://www.youtube.com/@channel', 'https://youtube.com.evil.io/playlist?list=PLabc_123', 'nonsense'])(
    'leaves %s to the ordinary reader',
    (address) => {
      expect(youtubeTarget(address)).toBeNull();
    },
  );
});

describe('embeddedJson', () => {
  it('takes exactly the object, through braces and quotes inside strings', () => {
    const html = '<script>var ytInitialData = {"a":"} \\" {","b":{"c":[1,{"d":2}]}};var other = {"x":1};</script>';
    expect(embeddedJson(html, 'ytInitialData = ')).toEqual({ a: '} " {', b: { c: [1, { d: 2 }] } });
    expect(embeddedJson(html, 'missing = ')).toBeNull();
    expect(embeddedJson('ytInitialData = {"a":', 'ytInitialData = ')).toBeNull();
  });
});

const page = (data: unknown): string => `<html><script>var ytInitialData = ${JSON.stringify(data)};</script></html>`;
const header = { playlistHeaderRenderer: { title: { simpleText: 'Neural networks' }, numVideosText: { runs: [{ text: '3' }, { text: ' videos' }] }, ownerText: { runs: [{ text: '3Blue1Brown' }] } } };
const meta = { playlistMetadataRenderer: { title: 'Neural networks', description: 'The basics.' } };

describe('readPlaylist', () => {
  it('lists the videos of the current layout, and says what the page left out', () => {
    const lockup = (id: string, title: string, length: string) => ({
      lockupViewModel: {
        contentId: id,
        contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
        metadata: { lockupMetadataViewModel: { title: { content: title } } },
        contentImage: { thumbnailViewModel: { overlays: [{ badges: [{ thumbnailBadgeViewModel: { text: length } }] }] } },
      },
    });
    const result = readPlaylist('u', page({ header, metadata: meta, contents: [lockup('aaaaaaaaaaa', 'What is a neural network?', '18:40'), lockup('bbbbbbbbbbb', 'Gradient descent', '20:33')] }));
    expect(result).toMatchObject({ title: 'Neural networks', description: 'The basics.', truncated: true });
    expect(result?.text.split('\n')).toEqual([
      'YouTube playlist by 3Blue1Brown: 3 videos.',
      '1. What is a neural network? (18:40) https://www.youtube.com/watch?v=aaaaaaaaaaa',
      '2. Gradient descent (20:33) https://www.youtube.com/watch?v=bbbbbbbbbbb',
      '1 more videos are not listed here: the page only carries the first 2.',
    ]);
  });

  it('still reads the older layout', () => {
    const classic = { playlistVideoRenderer: { videoId: 'ccccccccccc', title: { runs: [{ text: 'Backprop' }] }, lengthText: { simpleText: '12:47' } } };
    expect(readPlaylist('u', page({ contents: [classic] }))?.text).toContain('1. Backprop (12:47) https://www.youtube.com/watch?v=ccccccccccc');
  });

  it('returns nothing rather than an empty list when the data is not there', () => {
    expect(readPlaylist('u', '<html>consent wall</html>')).toBeNull();
  });
});

describe('readVideo', () => {
  it('gives the title, channel, length and description, and is honest about the rest', () => {
    const html = `<script>var ytInitialPlayerResponse = ${JSON.stringify({ videoDetails: { title: 'But what is a neural network?', author: '3Blue1Brown', lengthSeconds: '1120', shortDescription: 'Neurons and layers.\nMore.', keywords: ['math'] } })};</script>`;
    const result = readVideo('u', html);
    expect(result).toMatchObject({ title: 'But what is a neural network?', description: 'Neurons and layers.' });
    expect(result?.text).toContain('YouTube video by 3Blue1Brown.\nLength: 18 min 40 s.\nKeywords: math.\nOnly the description is available here');
    expect(readVideo('u', '<html></html>')).toBeNull();
  });
});
