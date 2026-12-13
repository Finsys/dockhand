package main

import (
	"encoding/json"
	"io"
	"math"
	"strconv"
	"strings"
	"testing"
	"time"
)

// mustStats decodes a JSON stats payload into containerStats for the tests.
func mustStats(t *testing.T, jsonStr string) *containerStats {
	t.Helper()
	var s containerStats
	if err := json.Unmarshal([]byte(jsonStr), &s); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return &s
}

const unixPayload = `{
  "read": "2026-09-15T10:00:01Z",
  "preread": "2026-09-15T10:00:00Z",
  "cpu_stats": {"cpu_usage": {"total_usage": 2000000000}, "system_cpu_usage": 20000000000, "online_cpus": 4},
  "precpu_stats": {"cpu_usage": {"total_usage": 1000000000}, "system_cpu_usage": 18000000000},
  "memory_stats": {"usage": 209715200, "stats": {"inactive_file": 52428800}}
}`

// Windows: no system_cpu_usage, privateworkingset present, 1000ms elapsed, 2 procs.
const windowsPayload = `{
  "read": "2026-09-15T10:00:01.0000000Z",
  "preread": "2026-09-15T10:00:00.0000000Z",
  "num_procs": 2,
  "cpu_stats": {"cpu_usage": {"total_usage": 500000000}},
  "precpu_stats": {"cpu_usage": {"total_usage": 400000000}},
  "memory_stats": {"privateworkingset": 134217728}
}`

func closeTo(a, b float64) bool { return math.Abs(a-b) < 1e-6 }

func TestCalcCPUPercentUnix(t *testing.T) {
	// cpuDelta=1e9, sysDelta=2e9, cpuCount=4 -> 0.5*4*100 = 200
	got := calcCPUPercent(mustStats(t, unixPayload))
	if !closeTo(got, 200) {
		t.Fatalf("unix cpu: got %v want 200", got)
	}
}

func TestCalcCPUPercentWindows(t *testing.T) {
	// cpuDelta=1e8, elapsed=1000ms, num_procs=2 -> possIntervals=2000
	// cpu = cpuDelta / (possIntervals*100) = 1e8/(2000*100) = 500. Matches the TS core.
	got := calcCPUPercent(mustStats(t, windowsPayload))
	want := 1e8 / (2 * 1000 * 100)
	if !closeTo(got, want) {
		t.Fatalf("windows cpu: got %v want %v", got, want)
	}
	if !closeTo(got, 500) {
		t.Fatalf("windows cpu: got %v want 500", got)
	}
	if got <= 0 {
		t.Fatalf("windows cpu must be > 0 (proves the Windows branch ran, not the Unix 0)")
	}
}

func TestCalcCPUPercentWindowsZeroElapsed(t *testing.T) {
	s := mustStats(t, windowsPayload)
	s.Preread = s.Read // no elapsed time
	if got := calcCPUPercent(s); got != 0 {
		t.Fatalf("zero elapsed must be 0, got %v", got)
	}
}

func TestCalcMemUsageUnix(t *testing.T) {
	// 200MiB usage - 50MiB cache = 150MiB
	got := calcMemUsage(mustStats(t, unixPayload))
	if got != 150*1024*1024 {
		t.Fatalf("unix mem: got %d want %d", got, 150*1024*1024)
	}
}

func TestCalcMemUsageWindows(t *testing.T) {
	// privateworkingset used directly, no cache subtraction
	got := calcMemUsage(mustStats(t, windowsPayload))
	if got != 128*1024*1024 {
		t.Fatalf("windows mem: got %d want %d", got, 128*1024*1024)
	}
	if got == 0 {
		t.Fatalf("windows mem must not be 0 (the #1574 symptom)")
	}
}

func TestCalcCPUPercentCounterReset(t *testing.T) {
	// precpu > cpu (counter reset / first sample). uint64 subtraction would wrap to a
	// huge positive; the fix must return 0, not garbage. Both Unix and Windows branches.
	unixReset := mustStats(t, `{"cpu_stats":{"cpu_usage":{"total_usage":1000},"system_cpu_usage":5000,"online_cpus":2},"precpu_stats":{"cpu_usage":{"total_usage":2000},"system_cpu_usage":4000},"memory_stats":{"usage":1000}}`)
	if got := calcCPUPercent(unixReset); got != 0 {
		t.Fatalf("unix counter reset must be 0 (no uint64 underflow garbage), got %v", got)
	}
	winReset := mustStats(t, `{"read":"2026-09-15T10:00:01Z","preread":"2026-09-15T10:00:00Z","num_procs":2,"cpu_stats":{"cpu_usage":{"total_usage":1000}},"precpu_stats":{"cpu_usage":{"total_usage":2000}},"memory_stats":{"privateworkingset":1000}}`)
	if got := calcCPUPercent(winReset); got != 0 {
		t.Fatalf("windows counter reset must be 0, got %v", got)
	}
}

func TestCalcCPUPercentSystemCounterReset(t *testing.T) {
	// cpu increases but SYSTEM counter went backwards -> sysDelta underflow guard.
	s := mustStats(t, `{"cpu_stats":{"cpu_usage":{"total_usage":2000},"system_cpu_usage":4000,"online_cpus":2},"precpu_stats":{"cpu_usage":{"total_usage":1000},"system_cpu_usage":5000},"memory_stats":{"usage":1000}}`)
	if got := calcCPUPercent(s); got != 0 {
		t.Fatalf("system counter reset must be 0, got %v", got)
	}
}

func TestPollWindowStartContinuesFromTheLastWindow(t *testing.T) {
	last := time.Date(2026, 11, 16, 10, 0, 0, 500, time.UTC)
	now := last.Add(60 * time.Second)
	got := pollWindowStart(last, now, 60*time.Second)
	// One nanosecond on: Docker includes since and until, so the event at the
	// last window's end is not read twice.
	if want := last.Add(time.Nanosecond); !got.Equal(want) {
		t.Fatalf("since = %v, want %v", got, want)
	}
}

func TestPollWindowStartCoversALongIntervalWhole(t *testing.T) {
	// The bug: every poll read the last 30 seconds whatever the interval, so a
	// 5-minute interval missed four and a half minutes of every five.
	last := time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)
	now := last.Add(5 * time.Minute)
	if got := pollWindowStart(last, now, 5*time.Minute); now.Sub(got) < 5*time.Minute-time.Nanosecond {
		t.Fatalf("window starts %v before now, want the whole interval", now.Sub(got))
	}
}

func TestPollWindowStartFirstPollReadsAtMostThirtySeconds(t *testing.T) {
	// A fresh collector (a restart) must not send again what was recorded just
	// before it, so the first window is the shorter of the interval and 30s.
	now := time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)
	if got := pollWindowStart(time.Time{}, now, 5*time.Minute); !got.Equal(now.Add(-firstPollLookBack)) {
		t.Fatalf("since = %v, want %v back", now.Sub(got), firstPollLookBack)
	}
	if got := pollWindowStart(time.Time{}, now, 20*time.Second); !got.Equal(now.Add(-20 * time.Second)) {
		t.Fatalf("since = %v, want the shorter interval back", now.Sub(got))
	}
}

func TestPollWindowStartDoesNotReplayALongOutage(t *testing.T) {
	last := time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)
	now := last.Add(maxPollCatchUp + time.Second)
	if got := pollWindowStart(last, now, 60*time.Second); !got.Equal(now.Add(-firstPollLookBack)) {
		t.Fatalf("since = %v, want a fresh window after a long gap", got)
	}
}

func TestPollWindowStartCatchesUpAShortOutage(t *testing.T) {
	// A missed poll or two: the next one reads everything since the last window.
	last := time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)
	now := last.Add(3 * time.Minute)
	if got := pollWindowStart(last, now, 60*time.Second); !got.Equal(last.Add(time.Nanosecond)) {
		t.Fatalf("since = %v, want just after the last window", got)
	}
}

func TestDockerTimestamp(t *testing.T) {
	ts := time.Unix(1794832642, 5).UTC()
	if got := dockerTimestamp(ts); got != "1794832642.000000005" {
		t.Fatalf("dockerTimestamp = %q", got)
	}
}

func TestPollUntilSurvivesReconfigureAndIsDroppedOnRemove(t *testing.T) {
	// configure() rebuilds every environment whenever any one changes; the window end
	// must outlive that, or the next poll replays what was already sent.
	m := newManager(json.NewEncoder(io.Discard))
	// Poll mode: in stream mode the started goroutine rightly drops the entry. Here it
	// fails to reach the socket and records nothing.
	m.eventMode = "poll"
	cfg := InMessage{Type: "configure", EnvID: 7, Name: "t", ConnectionType: "socket",
		Config: &EnvConfig{Type: "socket", SocketPath: "/nonexistent/docker.sock"}}
	m.configure(cfg)
	until := time.Date(2026, 11, 16, 10, 0, 0, 0, time.UTC)
	m.recordPollEnd(7, until)
	m.configure(cfg)
	m.mu.Lock()
	got := m.pollUntil[7]
	m.mu.Unlock()
	if !got.Equal(until) {
		t.Fatalf("pollUntil = %v after reconfigure, want %v", got, until)
	}
	m.remove(7)
	m.mu.Lock()
	_, kept := m.pollUntil[7]
	m.mu.Unlock()
	if kept {
		t.Fatal("pollUntil kept for a removed environment")
	}
}

func TestRecordPollEndOnlyMovesForwardAndOnlyForAKnownEnvironment(t *testing.T) {
	m := newManager(json.NewEncoder(io.Discard))
	m.envs[3] = &environment{id: 3, cancel: func() {}}
	later := time.Date(2026, 11, 16, 10, 5, 0, 0, time.UTC)
	m.recordPollEnd(3, later)
	m.recordPollEnd(3, later.Add(-time.Minute)) // a late, cancelled goroutine
	if got := m.pollUntil[3]; !got.Equal(later) {
		t.Fatalf("pollUntil moved back to %v", got)
	}
	m.recordPollEnd(3, time.Time{})
	if got := m.pollUntil[3]; !got.Equal(later) {
		t.Fatalf("a zero end replaced %v", got)
	}
	m.recordPollEnd(4, later) // removed or never configured
	if _, ok := m.pollUntil[4]; ok {
		t.Fatal("an end was recorded for an unknown environment")
	}
}

func TestCpuAgainstUsesTheDaemonPresampleWhenPresent(t *testing.T) {
	// A daemon that ignored one-shot: precpu filled. No prev needed.
	cur := mustStats(t, unixPayload)
	got, ok := cpuAgainst(cur, nil)
	if !ok || !closeTo(got, 200) {
		t.Fatalf("daemon presample: got %v ok=%v want 200", got, ok)
	}
}

func TestCpuAgainstNeedsAPreviousSampleForOneShot(t *testing.T) {
	cur := mustStats(t, `{"read":"2026-12-04T08:29:39Z","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":2000},"system_cpu_usage":5000,"online_cpus":2},"precpu_stats":{"cpu_usage":{"total_usage":0}},"memory_stats":{"usage":1}}`)
	if _, ok := cpuAgainst(cur, nil); ok {
		t.Fatalf("a one-shot sample without prev must not be usable")
	}
}

func TestCpuAgainstPodmanRealSamples(t *testing.T) {
	// Real stream=false one-shot payloads from Podman 5.4.2, 5s apart, container capped
	// at 0.25 CPU. Podman's system counter grew only 1.3e9 ns in that time on a 16-CPU
	// host, so the Docker ratio would read ~1565%; the wall-clock gap gives ~25%.
	prev := mustStats(t, `{"read":"2026-12-04T08:29:34.873678625+01:00","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":778895000},"system_cpu_usage":16083427587000,"online_cpus":16},"precpu_stats":{"cpu_usage":{"total_usage":0}},"memory_stats":{"usage":65536}}`)
	cur := mustStats(t, `{"read":"2026-12-04T08:29:39.937501344+01:00","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":2051624000},"system_cpu_usage":16084728462000,"online_cpus":16},"precpu_stats":{"cpu_usage":{"total_usage":0}},"memory_stats":{"usage":65536}}`)
	got, ok := cpuAgainst(cur, prev)
	// 1272729000 ns of CPU over 5.063822719 s.
	want := 1272729000.0 / 5063822719.0 * 100
	if !ok || !closeTo(got, want) || got < 25 || got > 25.3 {
		t.Fatalf("podman: got %v ok=%v want %v", got, ok, want)
	}
}

func TestCpuAgainstDockerOneShotMatchesTheDaemonRatio(t *testing.T) {
	// Docker's system counter sums every CPU: 4 CPUs over 1s = 4e9. 0.5e9 ns of CPU in
	// 1s is 50% by the wall clock and (0.5/4)*4*100 = 50% by the Docker ratio.
	prev := mustStats(t, `{"read":"2026-01-01T00:00:00Z","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":1000000000},"system_cpu_usage":100000000000,"online_cpus":4},"memory_stats":{"usage":1}}`)
	cur := mustStats(t, `{"read":"2026-01-01T00:00:01Z","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":1500000000},"system_cpu_usage":104000000000,"online_cpus":4},"memory_stats":{"usage":1}}`)
	got, ok := cpuAgainst(cur, prev)
	if !ok || !closeTo(got, 50) {
		t.Fatalf("docker one-shot: got %v ok=%v want 50", got, ok)
	}
}

func TestCpuAgainstCounterResetAndNoTimeGapGiveZero(t *testing.T) {
	prev := mustStats(t, `{"read":"2026-01-01T00:00:00Z","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":5000}},"memory_stats":{"usage":1}}`)
	reset := mustStats(t, `{"read":"2026-01-01T00:00:01Z","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":1000}},"memory_stats":{"usage":1}}`)
	if got, ok := cpuAgainst(reset, prev); !ok || got != 0 {
		t.Fatalf("counter reset: got %v ok=%v want 0", got, ok)
	}
	same := mustStats(t, `{"read":"2026-01-01T00:00:00Z","preread":"0001-01-01T00:00:00Z","cpu_stats":{"cpu_usage":{"total_usage":9000}},"memory_stats":{"usage":1}}`)
	if got, ok := cpuAgainst(same, prev); !ok || got != 0 {
		t.Fatalf("no time gap: got %v ok=%v want 0", got, ok)
	}
}

func TestCpuAgainstWindowsKeepsItsFormula(t *testing.T) {
	// 1e7 (100ns units) over 2 procs * 1000ms: 1e7 / (2000 * 100) = 50.
	prev := mustStats(t, `{"read":"2026-01-01T00:00:00Z","preread":"0001-01-01T00:00:00Z","num_procs":2,"cpu_stats":{"cpu_usage":{"total_usage":0}},"memory_stats":{"privateworkingset":10}}`)
	cur := mustStats(t, `{"read":"2026-01-01T00:00:01Z","preread":"0001-01-01T00:00:00Z","num_procs":2,"cpu_stats":{"cpu_usage":{"total_usage":10000000}},"memory_stats":{"privateworkingset":10}}`)
	if got, ok := cpuAgainst(cur, prev); !ok || !closeTo(got, 50) {
		t.Fatalf("windows: got %v ok=%v want 50", got, ok)
	}
}

func TestCpuAgainstWindowsDaemonPresample(t *testing.T) {
	// A Windows daemon that ignored one-shot: real preread, no system counter.
	// Its own pre-sample is used without any prev.
	got, ok := cpuAgainst(mustStats(t, windowsPayload), nil)
	if !ok || !closeTo(got, 500) {
		t.Fatalf("windows presample: got %v ok=%v want 500", got, ok)
	}
}

func TestCpuAgainstWindowsUsesThePreviousCounter(t *testing.T) {
	// prev counter 4e6, cur 1.4e7: delta 1e7 (100ns units) over 2 procs * 1000ms = 50.
	// Reading the current counter against 0 would give 70.
	prev := mustStats(t, `{"read":"2026-01-01T00:00:00Z","preread":"0001-01-01T00:00:00Z","num_procs":2,"cpu_stats":{"cpu_usage":{"total_usage":4000000}},"memory_stats":{"privateworkingset":10}}`)
	cur := mustStats(t, `{"read":"2026-01-01T00:00:01Z","preread":"0001-01-01T00:00:00Z","num_procs":2,"cpu_stats":{"cpu_usage":{"total_usage":14000000}},"memory_stats":{"privateworkingset":10}}`)
	if got, ok := cpuAgainst(cur, prev); !ok || !closeTo(got, 50) {
		t.Fatalf("windows prev counter: got %v ok=%v want 50", got, ok)
	}
}

func TestHasOwnPresample(t *testing.T) {
	cases := []struct {
		name string
		json string
		want bool
	}{
		{"system counter only (zero-date preread)", `{"preread":"0001-01-01T00:00:00Z","precpu_stats":{"system_cpu_usage":5}}`, true},
		{"real preread only", `{"preread":"2026-01-01T00:00:00Z"}`, true},
		{"one-shot: zero-date preread, no system counter", `{"preread":"0001-01-01T00:00:00Z"}`, false},
		{"no preread at all", `{}`, false},
	}
	for _, c := range cases {
		if got := hasOwnPresample(mustStats(t, c.json)); got != c.want {
			t.Fatalf("%s: got %v want %v", c.name, got, c.want)
		}
	}
}

func TestNewTopContainerNamesAndMemory(t *testing.T) {
	s := mustStats(t, `{"memory_stats":{"usage":3000,"limit":9000,"stats":{"inactive_file":1000}}}`)
	c := containerInfo{ID: "abc", Names: []string{"/web-1"}, Labels: map[string]string{"dockhand.name": " Web "}}
	got := newTopContainer(c, s, 12.3456, calcMemUsage(s))
	// 2000 / 9000 = 22.22%; name loses the leading slash; display name is the trimmed label.
	want := topContainer{ID: "abc", Name: "web-1", DisplayName: "Web", CPUPercent: 12.35, MemoryPercent: 22.22}
	if got != want {
		t.Fatalf("got %+v want %+v", got, want)
	}
	plain := newTopContainer(containerInfo{ID: "x", Names: []string{"/db"}}, mustStats(t, `{"memory_stats":{"usage":10}}`), 0, 10)
	if plain.DisplayName != "db" || plain.MemoryPercent != 0 {
		t.Fatalf("no label / no limit: got %+v", plain)
	}
}

func TestBusiestPicksTheHighestCPUOutOfAll(t *testing.T) {
	var all []topContainer
	for i := 0; i < 12; i++ {
		all = append(all, topContainer{ID: strconv.Itoa(i), CPUPercent: float64(i)})
	}
	// The busiest is the last one collected.
	all[11].CPUPercent = 216
	got := busiest(all, 3)
	if len(got) != 3 || got[0].ID != "11" || got[1].ID != "10" || got[2].ID != "9" {
		t.Fatalf("got %+v", got)
	}
	if len(busiest([]topContainer{{ID: "a"}}, 8)) != 1 {
		t.Fatalf("fewer than n must return all")
	}
}

func TestMetricsMessageTopContainersWireContract(t *testing.T) {
	// Node reads these exact keys (subprocess-manager.ts -> metrics-store.ts TopContainer).
	b, err := json.Marshal(OutMessage{Type: "metrics", TopContainers: []topContainer{{ID: "a", Name: "web", DisplayName: "Web", CPUPercent: 1.5, MemoryPercent: 2}}})
	if err != nil {
		t.Fatal(err)
	}
	var got struct {
		TopContainers []map[string]any `json:"topContainers"`
	}
	if err := json.Unmarshal(b, &got); err != nil || len(got.TopContainers) != 1 {
		t.Fatalf("decode: %v %s", err, b)
	}
	want := map[string]any{"id": "a", "name": "web", "displayName": "Web", "cpuPercent": 1.5, "memoryPercent": 2.0}
	for k, v := range want {
		if got.TopContainers[0][k] != v {
			t.Fatalf("key %s: got %v want %v (%s)", k, got.TopContainers[0][k], v, b)
		}
	}
	if len(got.TopContainers[0]) != len(want) {
		t.Fatalf("unexpected keys: %s", b)
	}
	// An empty list is still sent, so Node replaces a stale one.
	empty, _ := json.Marshal(OutMessage{Type: "metrics", TopContainers: []topContainer{}})
	if !strings.Contains(string(empty), `"topContainers":[]`) {
		t.Fatalf("empty list must be sent: %s", empty)
	}
}

func TestNewTopContainerWindowsLimitAndNameFallback(t *testing.T) {
	// Windows reports limit 1 when no cap was set: that is "no limit", memory % is 0.
	win := mustStats(t, `{"memory_stats":{"privateworkingset":500,"limit":1}}`)
	if got := newTopContainer(containerInfo{ID: "w", Names: []string{"/w"}}, win, 0, 500); got.MemoryPercent != 0 {
		t.Fatalf("windows limit 1: got %v want 0", got.MemoryPercent)
	}
	// A Unix limit of 1 byte is a real limit.
	unix := mustStats(t, `{"memory_stats":{"usage":1,"limit":1}}`)
	if got := newTopContainer(containerInfo{ID: "u", Names: []string{"/u"}}, unix, 0, 1); got.MemoryPercent != 100 {
		t.Fatalf("unix limit 1: got %v want 100", got.MemoryPercent)
	}
	// No names: the id is the name.
	if got := newTopContainer(containerInfo{ID: "abc123"}, unix, 0, 1); got.Name != "abc123" || got.DisplayName != "abc123" {
		t.Fatalf("name fallback: got %+v", got)
	}
}

func TestEnabledFlag(t *testing.T) {
	on, off := true, false
	if !enabled(nil) {
		t.Fatal("an absent flag must mean on")
	}
	if !enabled(&on) {
		t.Fatal("true must mean on")
	}
	if enabled(&off) {
		t.Fatal("false must mean off")
	}
}
