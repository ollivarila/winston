# Feature: Spotify

**PRD:** [PRD](../prd.md)

## Overview

Winston controls the owner's Spotify: what plays, where and how loud. He can
find tracks in the owner's own playlists, also in ones of thousands of tracks,
so that "play that song from my running mix" needs no uri.

## User stories

- **US-1** — As the owner, I want to tell him what to play, so that I do not
  have to reach for the app.
- **US-2** — As the owner, I want him to find a track in my playlists by part of
  its title, artist or album, so that I do not have to remember where it is.
- **US-3** — As the owner, I want to ask for a kind of music from a playlist,
  so that I do not have to name the songs.
- **US-4** — As the owner, I want him to keep the music going for as long as I
  want, so that it does not stop when what he queued runs out.

## Acceptance criteria

**US-1**

- He can tell what plays, on which device, and which devices can play.
- He can play a track, album, artist or playlist, resume, pause, skip, go back,
  set the volume, turn shuffle on or off, and add a track to the queue.
- A track, album, playlist or artist is given as a kind and an id, never as a
  uri: the tool builds the uri itself, from a value that does not start with it.
- A track found in a playlist plays from that playlist, so that it goes on with
  the playlist after it.
- He can play on a device named by the owner; a name that is not one says which
  there are.

**US-2**

- He can list the playlists, own and followed, with how many tracks each has,
  without reading any tracks, to find the one the owner names.
- A search can be limited to one playlist; then only that one is read.
- A playlist can be named by its name, id or uri. One that is not found gets an
  answer that lists the playlists there are.
- Every word of the search must match the title, artists or album; case and
  accents do not matter. Playlists are found by name.
- A track that is in several playlists is listed once, with all of them.
- Long answers show the first 30 tracks and say how many more match.
- A playlist is read again only when it changed since he last read it, so a
  search after the first is quick.

**US-3**

- He can see a playlist's artists with how many tracks each has, without
  reading every track.
- Given artists he chose, he can play up to 100 of the playlist's tracks by
  them, in random order. The playlist may be given by name, id or uri; a bare
  id is taken for one, so a model that drops the prefix still plays.
- Artists without a playlist, or with a uri as well, are refused with a message
  that shows how the call should look, rather than a guess at what was meant.

**US-4**

- When the owner asks, he turns on song events: he is told within about 10
  seconds each time a new song starts, with the next five songs.
- He turns them off when asked, by prompt. They stay as set over restarts and
  are off until first turned on.
- The song playing when they are turned on is not an event; pausing and resuming
  is not either. Music starting again after nothing played is.
- While they are off, Spotify is not asked anything.

## Edge cases

- **No active device** — he is told to name one, or to ask the owner to open
  Spotify.
- **No Premium** — Spotify refuses playback commands; he says so.
- **Followed playlists** — Spotify shares the tracks of a playlist only with its
  owner and collaborators. Their names are searched, their tracks are not, and
  he says how many were left out.
- **Too many requests** — requests go one at a time, with a pause between
  them, so that Spotify's limit is not reached. If it is anyway, he waits as
  long as Spotify asks, up to 30 seconds. Longer, he is told how long, and
  nothing is sent until then, also not after a restart or by the song events. A
  playlist read cut short goes on from where it stopped on the next try.
- **Restarts** — the tracks read are kept, so after a restart or release only
  playlists that changed are read again. If the kept copy cannot be read, all of
  them are read again.
- **Sign-in revoked** — he gets an error that says to sign in again.
- **Kind of music** — Spotify gives no genre or mood, so he chooses artists by
  what he knows of them. Artists he does not know he may leave out or guess
  wrong.
- **Song events cost** — each one is a run of his, so they are for when he is
  keeping the music going, not for always.
- **Missed song events** — a change that cannot be told, because Spotify or he
  is down, is told on a later check if the song still plays.
- **Podcasts** — episodes count as songs: they show in what plays, and their
  changes are events.
- **New refresh token** — Spotify may hand out a new one when signing in. It is
  used until a restart and not stored. If Spotify ever stops taking the old one,
  sign in again with `pnpm spotify:login`.
- **First search** — reads every playlist; a large library takes a while: about
  half a minute for a playlist of thousands of tracks.
- **Not set up** — without the Spotify variables he has no Spotify tools. With
  only some of them he does not start, so a typo is not missed.

## Non-goals

Searching the whole catalog, Liked Songs, changing playlists, playing music
without being asked, and turning song events on by himself.
