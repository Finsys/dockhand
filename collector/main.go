// Collection worker for Dockhand.
//
// A lightweight Go binary that handles background Docker API calls for
// metrics collection, event streaming, and disk usage checks.
// Communicates with the Node.js parent process via JSON lines on
// stdin (commands) and stdout (results).
package main

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

// ---------------------------------------------------------------------------
// IPC message types
// ---------------------------------------------------------------------------

// Inbound (stdin) messages from Node.js parent.
type InMessage struct {
	Type           string     `json:"type"`
	EnvID          int        `json:"envId,omitempty"`
	Name           string     `json:"name,omitempty"`
	Config         *EnvConfig `json:"config,omitempty"`
	ConnectionType string     `json:"connectionType,omitempty"`
	HawserToken    string     `json:"hawserToken,omitempty"`
	IntervalMs     int        `json:"intervalMs,omitempty"`
	Mode           string     `json:"mode,omitempty"`
	PollIntervalMs int        `json:"pollIntervalMs,omitempty"`
	// configure: which loops run for the environment; absent means on.
	Metrics *bool `json:"metrics,omitempty"`
	Events  *bool `json:"events,omitempty"`
}

// enabled reads an optional on/off flag, absent meaning on.
func enabled(flag *bool) bool {
	return flag == nil || *flag
}

type EnvConfig struct {
	Type       string `json:"type"` // "socket", "http", "https"
	SocketPath string `json:"socketPath,omitempty"`
	Host       string `json:"host,omitempty"`
	Port       int    `json:"port,omitempty"`
	CA         string `json:"ca,omitempty"`
	Cert       string `json:"cert,omitempty"`
	Key        string `json:"key,omitempty"`
	SkipVerify bool   `json:"skipVerify,omitempty"`
}

// Outbound (stdout) messages to Node.js parent.
type OutMessage struct {
	Type  string          `json:"type"`
	EnvID int             `json:"envId,omitempty"`
	// Status
	Online *bool  `json:"online,omitempty"`
	Error  string `json:"error,omitempty"`
	// Events
	Event json.RawMessage `json:"event,omitempty"`
	// Disk
	Data json.RawMessage `json:"data,omitempty"`
	Info json.RawMessage `json:"info,omitempty"`
	// Metrics
	CPU      *float64 `json:"cpu,omitempty"`
	MemPct   *float64 `json:"memPercent,omitempty"`
	MemUsed  *int64   `json:"memUsed,omitempty"`
	MemTotal *int64   `json:"memTotal,omitempty"`
	CPUCount *int     `json:"cpuCount,omitempty"`
	// Busiest containers of the environment, by CPU.
	// Always sent with metrics (empty when nothing runs) so a stale list is replaced.
	TopContainers []topContainer `json:"topContainers"`
}

// ---------------------------------------------------------------------------
// Docker API response types (minimal, only what we need)
// ---------------------------------------------------------------------------

type containerInfo struct {
	ID     string            `json:"Id"`
	State  string            `json:"State"`
	Names  []string          `json:"Names"`
	Labels map[string]string `json:"Labels"`
}

// topContainer is one entry of an environment's busiest containers, sent with its metrics.
type topContainer struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	DisplayName   string  `json:"displayName"`
	CPUPercent    float64 `json:"cpuPercent"`
	MemoryPercent float64 `json:"memoryPercent"`
}

// topContainerCount is how many of the busiest containers are reported per environment.
const topContainerCount = 8

type containerStats struct {
	// Read/Preread timestamps and NumProcs are used for the Windows CPU formula,
	// which has no system_cpu_usage to divide by (#1574).
	Read     string `json:"read"`
	Preread  string `json:"preread"`
	NumProcs uint32 `json:"num_procs"`
	CPUStats struct {
		CPUUsage struct {
			TotalUsage uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
		SystemCPUUsage uint64 `json:"system_cpu_usage"`
		OnlineCPUs     int    `json:"online_cpus"`
	} `json:"cpu_stats"`
	PrecpuStats struct {
		CPUUsage struct {
			TotalUsage uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
		SystemCPUUsage uint64 `json:"system_cpu_usage"`
	} `json:"precpu_stats"`
	MemoryStats struct {
		Usage uint64 `json:"usage"`
		Limit uint64 `json:"limit"`
		// Windows reports memory as privateworkingset (already cache-free) instead
		// of usage; a nil pointer means the payload is a Unix one (#1574).
		PrivateWorkingSet *uint64 `json:"privateworkingset"`
		Stats             struct {
			InactiveFile      uint64 `json:"inactive_file"`
			TotalInactiveFile uint64 `json:"total_inactive_file"`
		} `json:"stats"`
	} `json:"memory_stats"`
}

// calcCPUPercent mirrors src/lib/server/stats-calc-core.ts. Unix uses the
// cpu-vs-system delta ratio; Windows has no system_cpu_usage, so it uses the
// wall-clock formula (num_procs * elapsed) - detected by privateworkingset (#1574).
func calcCPUPercent(s *containerStats) float64 {
	// Compare BEFORE subtracting: uint64 underflow (precpu > cpu on a first sample
	// or a counter reset) would wrap to a huge positive and slip past a >0 guard,
	// producing an absurd CPU%. A non-increasing counter means no usage -> 0.
	cur := s.CPUStats.CPUUsage.TotalUsage
	prev := s.PrecpuStats.CPUUsage.TotalUsage
	if cur <= prev {
		return 0
	}
	cpuDelta := float64(cur - prev)

	if s.MemoryStats.PrivateWorkingSet != nil {
		read, errR := time.Parse(time.RFC3339Nano, s.Read)
		preread, errP := time.Parse(time.RFC3339Nano, s.Preread)
		if errR != nil || errP != nil {
			return 0
		}
		// possIntervals = num_procs * elapsed-MILLISECONDS; cpu% = cpuDelta / (possIntervals*100).
		// Matches the Docker CLI / Portainer Windows formula and the TS core.
		elapsedMs := float64(read.Sub(preread).Milliseconds())
		possIntervals := float64(s.NumProcs) * elapsedMs
		if possIntervals > 0 {
			return cpuDelta / (possIntervals * 100)
		}
		return 0
	}

	curSys := s.CPUStats.SystemCPUUsage
	prevSys := s.PrecpuStats.SystemCPUUsage
	if curSys <= prevSys {
		return 0
	}
	sysDelta := float64(curSys - prevSys)
	cpuCount := s.CPUStats.OnlineCPUs
	if cpuCount == 0 {
		cpuCount = 1
	}
	return (cpuDelta / sysDelta) * float64(cpuCount) * 100
}

// calcMemUsage mirrors the TS core: Windows uses privateworkingset (cache-free),
// Unix subtracts inactive-file cache from usage.
func calcMemUsage(s *containerStats) uint64 {
	if s.MemoryStats.PrivateWorkingSet != nil {
		return *s.MemoryStats.PrivateWorkingSet
	}
	memUsage := s.MemoryStats.Usage
	memCache := s.MemoryStats.Stats.InactiveFile
	if memCache == 0 {
		memCache = s.MemoryStats.Stats.TotalInactiveFile
	}
	if memCache > 0 && memCache < memUsage {
		return memUsage - memCache
	}
	return memUsage
}

// hasOwnPresample reports whether the daemon filled precpu_stats itself (a daemon
// that ignores one-shot): a non-zero system counter or a real preread time.
func hasOwnPresample(s *containerStats) bool {
	return s.PrecpuStats.SystemCPUUsage > 0 || (s.Preread != "" && !strings.HasPrefix(s.Preread, "0001-"))
}

// cpuAgainst is one container's CPU%: from the daemon's own pre-sample when it took
// one, else against prev, this collector's earlier sample. Linux uses the wall-clock
// gap between the two reads (Podman's system_cpu_usage is not comparable to
// Docker's); Windows keeps its num_procs formula. ok is false without a usable prev.
func cpuAgainst(cur, prev *containerStats) (float64, bool) {
	if hasOwnPresample(cur) {
		return calcCPUPercent(cur), true
	}
	if prev == nil {
		return 0, false
	}
	if cur.MemoryStats.PrivateWorkingSet != nil {
		merged := *cur
		merged.Preread = prev.Read
		merged.PrecpuStats.CPUUsage.TotalUsage = prev.CPUStats.CPUUsage.TotalUsage
		return calcCPUPercent(&merged), true
	}
	if cur.CPUStats.CPUUsage.TotalUsage <= prev.CPUStats.CPUUsage.TotalUsage {
		return 0, true
	}
	r1, e1 := time.Parse(time.RFC3339Nano, prev.Read)
	r2, e2 := time.Parse(time.RFC3339Nano, cur.Read)
	if e1 != nil || e2 != nil || !r2.After(r1) {
		return 0, true
	}
	delta := float64(cur.CPUStats.CPUUsage.TotalUsage - prev.CPUStats.CPUUsage.TotalUsage)
	return delta / float64(r2.Sub(r1).Nanoseconds()) * 100, true
}

// newTopContainer builds a top-containers entry the way the TS stats core does:
// the display name is the dockhand.name label, memory is a share of the limit.
func newTopContainer(c containerInfo, s *containerStats, cpu float64, mem uint64) topContainer {
	name := c.ID
	if len(c.Names) > 0 {
		name = strings.TrimPrefix(c.Names[0], "/")
	}
	display := strings.TrimSpace(c.Labels["dockhand.name"])
	if display == "" {
		display = name
	}
	limit := s.MemoryStats.Limit
	if s.MemoryStats.PrivateWorkingSet != nil && limit <= 1 {
		limit = 0
	}
	var memPct float64
	if limit > 0 {
		memPct = float64(mem) / float64(limit) * 100
	}
	return topContainer{ID: c.ID, Name: name, DisplayName: display, CPUPercent: round2(cpu), MemoryPercent: round2(memPct)}
}

// busiest returns the n entries with the highest CPU, highest first.
func busiest(all []topContainer, n int) []topContainer {
	sort.SliceStable(all, func(i, j int) bool { return all[i].CPUPercent > all[j].CPUPercent })
	if len(all) > n {
		all = all[:n]
	}
	return all
}

func round2(v float64) float64 { return math.Round(v*100) / 100 }

type dockerInfo struct {
	MemTotal int64 `json:"MemTotal"`
	NCPU     int   `json:"NCPU"`
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const statsConcurrency = 16 // Max parallel stats calls per environment (the transport allows 16 connections per host)

// freshGap is the wait before re-sampling containers that have no earlier sample.
const freshGap = time.Second

// ---------------------------------------------------------------------------
// Environment manager
// ---------------------------------------------------------------------------

type environment struct {
	id             int
	name           string
	connectionType string
	hawserToken    string
	client         *http.Client
	streamClient   *http.Client
	transport      *http.Transport
	streamTransport *http.Transport
	baseURL        string
	cancel         context.CancelFunc
	ctx            context.Context
	statusMu       sync.Mutex // guards online + statusReported (written from metrics + events goroutines)
	online         bool
	statusReported bool // true after first env_status message sent
	// prevStats holds each running container's last one-shot sample; only the
	// metrics goroutine touches it.
	prevStats map[string]*containerStats
}

// sampleAll takes one one-shot stats sample per container, statsConcurrency at a
// time. A container whose call fails is absent from the result.
func (e *environment) sampleAll(containers []containerInfo) map[string]*containerStats {
	out := make(map[string]*containerStats, len(containers))
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, statsConcurrency)
	for _, c := range containers {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			ctx, cancel := context.WithTimeout(e.ctx, 10*time.Second)
			defer cancel()
			resp, err := e.doRequest(ctx, "GET", fmt.Sprintf("/containers/%s/stats?stream=false&one-shot=true", id))
			if err != nil {
				return
			}
			defer resp.Body.Close()
			if resp.StatusCode/100 != 2 {
				io.Copy(io.Discard, resp.Body)
				return
			}
			var st containerStats
			if json.NewDecoder(resp.Body).Decode(&st) != nil {
				return
			}
			mu.Lock()
			out[id] = &st
			mu.Unlock()
		}(c.ID)
	}
	wg.Wait()
	return out
}

// markOnline records the env as online and reports whether this is a transition
// that should be sent as an env_status message. Atomic under statusMu so the
// metrics and events goroutines can't race on the bool pair.
func (e *environment) markOnline() bool {
	e.statusMu.Lock()
	defer e.statusMu.Unlock()
	if !e.online || !e.statusReported {
		e.online = true
		e.statusReported = true
		return true
	}
	return false
}

// markOffline is the offline counterpart of markOnline.
func (e *environment) markOffline() bool {
	e.statusMu.Lock()
	defer e.statusMu.Unlock()
	if e.online || !e.statusReported {
		e.online = false
		e.statusReported = true
		return true
	}
	return false
}

// forceOffline unconditionally marks the env offline (caller always reports).
func (e *environment) forceOffline() {
	e.statusMu.Lock()
	defer e.statusMu.Unlock()
	e.online = false
}

// closeTransports releases idle connections held by the environment's HTTP transports.
// Must be called when an environment is removed or reconfigured to prevent connection pool leaks.
func (e *environment) closeTransports() {
	if e.transport != nil {
		e.transport.CloseIdleConnections()
	}
	if e.streamTransport != nil {
		e.streamTransport.CloseIdleConnections()
	}
}

type manager struct {
	mu              sync.Mutex
	envs            map[int]*environment
	metricsInterval time.Duration
	eventMode       string // "stream" or "poll"
	pollInterval    time.Duration
	diskInterval    time.Duration
	// End of the last poll window read per environment (poll mode). Kept here, not on
	// the environment, so a reconfigure, which rebuilds every environment, does not
	// make the next poll read again what was already sent. Guarded by mu.
	pollUntil map[int]time.Time
	output    *json.Encoder
	outputMu  sync.Mutex
}

func newManager(output *json.Encoder) *manager {
	return &manager{
		envs:            make(map[int]*environment),
		metricsInterval: 30 * time.Second,
		eventMode:       "stream",
		pollInterval:    60 * time.Second,
		diskInterval:    5 * time.Minute,
		pollUntil:       make(map[int]time.Time),
		output:          output,
	}
}

func (m *manager) send(msg OutMessage) {
	m.outputMu.Lock()
	defer m.outputMu.Unlock()
	_ = m.output.Encode(msg)
}

func boolPtr(v bool) *bool          { return &v }
func float64Ptr(v float64) *float64 { return &v }
func int64Ptr(v int64) *int64       { return &v }
func intPtr(v int) *int             { return &v }

// drainAndClose discards a response body and closes it (for connection reuse).
func drainAndClose(resp *http.Response) {
	if resp != nil && resp.Body != nil {
		io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
	}
}

// ---------------------------------------------------------------------------
// Docker HTTP client construction
// ---------------------------------------------------------------------------

func buildClients(cfg *EnvConfig) (client *http.Client, streamClient *http.Client, tp *http.Transport, stp *http.Transport, baseURL string, err error) {
	var transport *http.Transport
	var streamTransport *http.Transport

	switch cfg.Type {
	case "socket":
		socketPath := cfg.SocketPath
		if socketPath == "" {
			socketPath = "/var/run/docker.sock"
		}
		dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
			return (&net.Dialer{}).DialContext(ctx, "unix", socketPath)
		}
		transport = &http.Transport{
			DialContext:         dial,
			MaxIdleConns:        16,
			MaxIdleConnsPerHost: 16,
			MaxConnsPerHost:     16,
			IdleConnTimeout:     90 * time.Second,
		}
		streamTransport = &http.Transport{
			DialContext:         dial,
			MaxIdleConns:        4,
			MaxIdleConnsPerHost: 4,
			MaxConnsPerHost:     4,
			IdleConnTimeout:     0,
		}
		baseURL = "http://localhost"

	case "http":
		// Explicit dial timeout and TCP keepalive so connections over dead
		// tunnels (VPN/Tailscale drops) are detected at kernel level instead
		// of hanging indefinitely.
		tcpDial := (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}).DialContext
		transport = &http.Transport{
			DialContext:         tcpDial,
			MaxIdleConns:        16,
			MaxIdleConnsPerHost: 16,
			MaxConnsPerHost:     16,
			IdleConnTimeout:     90 * time.Second,
		}
		streamTransport = &http.Transport{
			DialContext:         tcpDial,
			MaxIdleConns:        4,
			MaxIdleConnsPerHost: 4,
			MaxConnsPerHost:     4,
			IdleConnTimeout:     0,
		}
		baseURL = fmt.Sprintf("http://%s:%d", cfg.Host, cfg.Port)

	case "https":
		tlsCfg, tlsErr := buildTLSConfig(cfg)
		if tlsErr != nil {
			return nil, nil, nil, nil, "", tlsErr
		}
		streamTLSCfg := tlsCfg.Clone()

		tcpDial := (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 15 * time.Second}).DialContext
		transport = &http.Transport{
			DialContext:         tcpDial,
			TLSClientConfig:     tlsCfg,
			MaxIdleConns:        16,
			MaxIdleConnsPerHost: 16,
			MaxConnsPerHost:     16,
			IdleConnTimeout:     90 * time.Second,
		}
		streamTransport = &http.Transport{
			DialContext:         tcpDial,
			TLSClientConfig:     streamTLSCfg,
			MaxIdleConns:        4,
			MaxIdleConnsPerHost: 4,
			MaxConnsPerHost:     4,
			IdleConnTimeout:     0,
		}
		baseURL = fmt.Sprintf("https://%s:%d", cfg.Host, cfg.Port)

	default:
		return nil, nil, nil, nil, "", fmt.Errorf("unsupported connection type: %s", cfg.Type)
	}

	client = &http.Client{Transport: transport, Timeout: 30 * time.Second}
	streamClient = &http.Client{Transport: streamTransport, Timeout: 0}
	return client, streamClient, transport, streamTransport, baseURL, nil
}

func buildTLSConfig(cfg *EnvConfig) (*tls.Config, error) {
	if cfg.SkipVerify {
		fmt.Fprintf(os.Stderr, "[collector] WARNING: TLS verification disabled for %s — this is insecure\n", cfg.Host)
	}
	tlsCfg := &tls.Config{
		InsecureSkipVerify: cfg.SkipVerify,
		ServerName:         cfg.Host, // Explicit SNI for IP-based hosts
	}

	if cfg.CA != "" {
		// Start from system cert pool so intermediate CAs can chain to system roots
		pool, err := x509.SystemCertPool()
		if err != nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM([]byte(cfg.CA)) {
			return nil, fmt.Errorf("failed to parse CA certificate")
		}
		tlsCfg.RootCAs = pool
	}

	if cfg.Cert != "" && cfg.Key != "" {
		cert, err := tls.X509KeyPair([]byte(cfg.Cert), []byte(cfg.Key))
		if err != nil {
			return nil, fmt.Errorf("failed to parse client cert/key: %w", err)
		}
		tlsCfg.Certificates = []tls.Certificate{cert}
	}

	return tlsCfg, nil
}

// ---------------------------------------------------------------------------
// Docker API helpers
// ---------------------------------------------------------------------------

func (e *environment) doRequest(ctx context.Context, method, path string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, e.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	if e.hawserToken != "" {
		req.Header.Set("X-Hawser-Token", e.hawserToken)
	}
	return e.client.Do(req)
}

func (e *environment) doStreamRequest(ctx context.Context, method, path string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, e.baseURL+path, nil)
	if err != nil {
		return nil, err
	}
	if e.hawserToken != "" {
		req.Header.Set("X-Hawser-Token", e.hawserToken)
	}
	return e.streamClient.Do(req)
}

func (e *environment) ping(ctx context.Context) error {
	attempt := func() error {
		pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		resp, err := e.doRequest(pingCtx, "GET", "/_ping")
		if err != nil {
			return err
		}
		drainAndClose(resp)
		if resp.StatusCode != 200 {
			return fmt.Errorf("ping returned status %d", resp.StatusCode)
		}
		return nil
	}

	if err := attempt(); err == nil {
		return nil
	} else if ctx.Err() != nil {
		return err
	}

	// Stale pooled connections (e.g. after a VPN/tunnel drop) hang requests
	// until timeout while the host is actually reachable. Evict the pool and
	// retry once on a guaranteed-fresh connection.
	e.closeTransports()
	return attempt()
}

// ---------------------------------------------------------------------------
// Metrics collection goroutine
// ---------------------------------------------------------------------------

func (m *manager) runMetrics(env *environment) {
	m.collectMetrics(env)

	ticker := time.NewTicker(m.metricsInterval)
	defer ticker.Stop()

	for {
		select {
		case <-env.ctx.Done():
			return
		case <-ticker.C:
			m.mu.Lock()
			interval := m.metricsInterval
			m.mu.Unlock()
			ticker.Reset(interval)
			m.collectMetrics(env)
		}
	}
}

func (m *manager) collectMetrics(env *environment) {
	if err := env.ping(env.ctx); err != nil {
		if env.markOffline() {
			m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(false), Error: "Docker not reachable: " + err.Error()})
		}
		return
	}

	if env.markOnline() {
		m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(true)})
	}

	// List running containers
	ctx, cancel := context.WithTimeout(env.ctx, 15*time.Second)
	defer cancel()

	resp, err := env.doRequest(ctx, "GET", "/containers/json?all=false")
	if err != nil {
		m.send(OutMessage{Type: "error", EnvID: env.id, Error: fmt.Sprintf("list containers: %s", err)})
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode/100 != 2 {
		io.Copy(io.Discard, resp.Body)
		return
	}

	var containers []containerInfo
	if err := json.NewDecoder(resp.Body).Decode(&containers); err != nil {
		return
	}

	// Filter to running containers only
	running := make([]containerInfo, 0, len(containers))
	for _, c := range containers {
		if c.State == "running" {
			running = append(running, c)
		}
	}

	// One-shot samples (no 1s daemon-side CPU wait); CPU comes from the delta against
	// this environment's previous sample. Containers with none yet are sampled again
	// after a short gap so the first reading already has a delta.
	samples := env.sampleAll(running)
	prev := env.prevStats
	if prev == nil {
		prev = map[string]*containerStats{}
	}
	var fresh []containerInfo
	for _, c := range running {
		if cur := samples[c.ID]; cur != nil {
			if _, ok := cpuAgainst(cur, prev[c.ID]); !ok {
				fresh = append(fresh, c)
			}
		}
	}
	if len(fresh) > 0 {
		next := map[string]*containerStats{}
		for k, v := range prev {
			next[k] = v
		}
		for _, c := range fresh {
			next[c.ID] = samples[c.ID]
		}
		prev = next
		select {
		case <-env.ctx.Done():
			return
		case <-time.After(freshGap):
		}
		for id, st := range env.sampleAll(fresh) {
			samples[id] = st
		}
	}

	var totalCPU float64
	var totalMem uint64
	tops := []topContainer{}
	kept := make(map[string]*containerStats, len(samples))
	for _, c := range running {
		cur := samples[c.ID]
		if cur == nil {
			// A failed call keeps the earlier sample for the next round.
			if p := env.prevStats[c.ID]; p != nil {
				kept[c.ID] = p
			}
			continue
		}
		cpu, _ := cpuAgainst(cur, prev[c.ID])
		mem := calcMemUsage(cur)
		totalCPU += cpu
		totalMem += mem
		kept[c.ID] = cur
		tops = append(tops, newTopContainer(c, cur, cpu, mem))
	}
	env.prevStats = kept

	// Get docker info for MemTotal and NCPU
	iCtx, iCancel := context.WithTimeout(env.ctx, 10*time.Second)
	defer iCancel()

	var info dockerInfo
	iResp, iErr := env.doRequest(iCtx, "GET", "/info")
	if iErr == nil {
		defer iResp.Body.Close()
		if iResp.StatusCode/100 == 2 {
			json.NewDecoder(iResp.Body).Decode(&info)
		} else {
			io.Copy(io.Discard, iResp.Body)
		}
	}

	memTotal := info.MemTotal
	cpuCount := info.NCPU
	if cpuCount == 0 {
		cpuCount = 1
	}

	normalizedCPU := totalCPU / float64(cpuCount)
	// Host-normalized CPU can never legitimately exceed 100% of total host
	// capacity. Values >100 are a transient artifact — a freshly started
	// container's first stats sample has precpu_stats≈0, so cpuDelta is its
	// whole lifetime usage, producing a garbage spike. Clamp so the artifact
	// never enters history and blows out the dashboard chart (#1279).
	if normalizedCPU > 100 {
		normalizedCPU = 100
	}
	var memPct float64
	if memTotal > 0 {
		memPct = (float64(totalMem) / float64(memTotal)) * 100
	}

	if !math.IsNaN(normalizedCPU) && !math.IsInf(normalizedCPU, 0) && memTotal > 0 {
		m.send(OutMessage{
			Type:     "metrics",
			EnvID:    env.id,
			CPU:      float64Ptr(normalizedCPU),
			MemPct:   float64Ptr(memPct),
			MemUsed:  int64Ptr(int64(totalMem)),
			MemTotal: int64Ptr(memTotal),
			CPUCount: intPtr(cpuCount),
			TopContainers: busiest(tops, topContainerCount),
		})
	}
}

// ---------------------------------------------------------------------------
// Event streaming goroutine
// ---------------------------------------------------------------------------

func (m *manager) runEvents(env *environment) {
	reconnectDelay := 5 * time.Second
	maxReconnectDelay := 60 * time.Second

	// Reusable timer to avoid time.After leaks in select statements.
	// Stopped and drained between uses to prevent firing stale timers.
	delayTimer := time.NewTimer(0)
	if !delayTimer.Stop() {
		<-delayTimer.C
	}

	waitOrCancel := func(d time.Duration) bool {
		delayTimer.Reset(d)
		select {
		case <-env.ctx.Done():
			if !delayTimer.Stop() {
				<-delayTimer.C
			}
			return false
		case <-delayTimer.C:
			return true
		}
	}

	for {
		if env.ctx.Err() != nil {
			return
		}

		m.mu.Lock()
		mode := m.eventMode
		pollInterval := m.pollInterval
		if mode != "poll" {
			// The stream sees these events; a later switch back to poll starts afresh.
			delete(m.pollUntil, env.id)
		}
		m.mu.Unlock()

		if mode == "poll" {
			m.pollEvents(env)
			if !waitOrCancel(pollInterval) {
				return
			}
			continue
		}

		// Stream mode
		if err := env.ping(env.ctx); err != nil {
			if env.markOffline() {
				m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(false), Error: "Docker not reachable: " + err.Error()})
			}
			if !waitOrCancel(reconnectDelay) {
				return
			}
			reconnectDelay = minDuration(reconnectDelay*2, maxReconnectDelay)
			continue
		}

		if env.markOnline() {
			m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(true)})
		}
		reconnectDelay = 5 * time.Second

		// Open event stream
		resp, err := env.doStreamRequest(env.ctx, "GET", "/events?type=container")
		if err != nil {
			if env.ctx.Err() != nil {
				return
			}
			env.forceOffline()
			m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(false), Error: err.Error()})
			if !waitOrCancel(reconnectDelay) {
				return
			}
			reconnectDelay = minDuration(reconnectDelay*2, maxReconnectDelay)
			continue
		}

		if resp.StatusCode/100 != 2 {
			drainAndClose(resp)
			if !waitOrCancel(reconnectDelay) {
				return
			}
			reconnectDelay = minDuration(reconnectDelay*2, maxReconnectDelay)
			continue
		}

		// Read events line-by-line with a bounded buffer.
		// Docker events are newline-delimited JSON; using bufio.Scanner
		// avoids json.Decoder's unbounded internal buffer growth.
		//
		// Force-close the body on context cancellation so scanner.Scan()
		// unblocks. Without this, the goroutine can leak if the transport's
		// internal cancel watcher doesn't fire (Go runtime implementation detail).
		//
		// The watchdog ticker handles half-open connections (e.g. after a
		// VPN/tunnel drop): the stream client has no timeout, so Scan() would
		// otherwise block forever on a dead connection that never errors.
		// A failed ping (which retries on a fresh connection internally)
		// means the host is unreachable — close the body so the reconnect
		// loop takes over.
		bodyDone := make(chan struct{})
		var closeBodyOnce sync.Once
		closeBody := func() { closeBodyOnce.Do(func() { resp.Body.Close() }) }
		go func() {
			watchdog := time.NewTicker(90 * time.Second)
			defer watchdog.Stop()
			for {
				select {
				case <-env.ctx.Done():
					closeBody()
					return
				case <-bodyDone:
					return
				case <-watchdog.C:
					if env.ping(env.ctx) != nil {
						closeBody()
						return
					}
				}
			}
		}()

		eventScanner := bufio.NewScanner(resp.Body)
		eventScanner.Buffer(make([]byte, 0, 64*1024), 1024*1024) // 64KB initial, 1MB max
		for eventScanner.Scan() {
			if env.ctx.Err() != nil {
				break
			}
			line := eventScanner.Bytes()
			if len(line) == 0 {
				continue
			}
			// Validate JSON and forward as raw message
			if json.Valid(line) {
				m.send(OutMessage{
					Type:  "container_event",
					EnvID: env.id,
					Event: json.RawMessage(append([]byte(nil), line...)),
				})
			}
		}
		close(bodyDone)
		closeBody()

		if env.ctx.Err() != nil {
			return
		}

		// Stream ended — reconnect
		if !waitOrCancel(reconnectDelay) {
			return
		}
		reconnectDelay = minDuration(reconnectDelay*2, maxReconnectDelay)
	}
}

func (m *manager) pollEvents(env *environment) {
	if err := env.ping(env.ctx); err != nil {
		if env.markOffline() {
			m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(false), Error: "Docker not reachable: " + err.Error()})
		}
		return
	}

	if env.markOnline() {
		m.send(OutMessage{Type: "env_status", EnvID: env.id, Online: boolPtr(true)})
	}

	m.mu.Lock()
	interval := m.pollInterval
	lastUntil := m.pollUntil[env.id]
	m.mu.Unlock()
	now := time.Now()
	since := pollWindowStart(lastUntil, now, interval)

	ctx, cancel := context.WithTimeout(env.ctx, 15*time.Second)
	defer cancel()

	resp, err := env.doRequest(ctx, "GET", fmt.Sprintf("/events?type=container&since=%s&until=%s", dockerTimestamp(since), dockerTimestamp(now)))
	if err != nil {
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode/100 != 2 {
		io.Copy(io.Discard, resp.Body)
		return
	}

	pollScanner := bufio.NewScanner(resp.Body)
	pollScanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	var lastSent time.Time
	for pollScanner.Scan() {
		line := pollScanner.Bytes()
		if len(line) == 0 {
			continue
		}
		if json.Valid(line) {
			m.send(OutMessage{
				Type:  "container_event",
				EnvID: env.id,
				Event: json.RawMessage(append([]byte(nil), line...)),
			})
			var ev struct {
				TimeNano int64 `json:"timeNano"`
			}
			if json.Unmarshal(line, &ev) == nil && ev.TimeNano > 0 {
				lastSent = time.Unix(0, ev.TimeNano)
			}
		}
	}
	// A window read to the end moves on to now. A broken read resumes AT the last event
	// sent (pollWindowStart adds 1ns): another event at that same instant is not lost,
	// at the cost of that one event possibly arriving twice.
	done := now
	if pollScanner.Err() != nil {
		done = time.Time{}
		if !lastSent.IsZero() {
			done = lastSent.Add(-time.Nanosecond)
		}
	}
	m.recordPollEnd(env.id, done)
}

// recordPollEnd stores where an environment's next poll window starts. Only forward,
// and only while the environment is registered: a goroutine cancelled by configure or
// remove may finish its read late, and must neither move the end back nor bring back
// the entry of a removed environment.
func (m *manager) recordPollEnd(envID int, done time.Time) {
	if done.IsZero() {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, ok := m.envs[envID]; ok && done.After(m.pollUntil[envID]) {
		m.pollUntil[envID] = done
	}
}

// maxPollCatchUp bounds how far back a poll reads after the collector couldn't
// reach Docker: events older than this are not replayed as if they had just
// happened. Twice the longest poll interval Dockhand allows (5 minutes).
const maxPollCatchUp = 10 * time.Minute

// firstPollLookBack is how far back a poll with no previous window reads (a fresh
// collector, or after a long outage): at most 30 seconds, so a restart does not
// send again what was recorded just before it.
const firstPollLookBack = 30 * time.Second

// pollWindowStart returns where a poll's window of Docker events starts: just
// after the end of the last window read in full, so no event between two polls
// is lost or read twice, whatever the poll interval (#1886). The first poll, and
// one after a gap longer than maxPollCatchUp, read one interval back, at most
// firstPollLookBack.
func pollWindowStart(lastUntil, now time.Time, interval time.Duration) time.Time {
	if lastUntil.IsZero() || now.Sub(lastUntil) > maxPollCatchUp {
		return now.Add(-minDuration(interval, firstPollLookBack))
	}
	// Docker's since and until both include their own instant.
	return lastUntil.Add(time.Nanosecond)
}

// dockerTimestamp formats a time as Docker's events API takes it: Unix seconds
// with nanoseconds.
func dockerTimestamp(t time.Time) string {
	return fmt.Sprintf("%d.%09d", t.Unix(), t.Nanosecond())
}

// ---------------------------------------------------------------------------
// Disk usage check goroutine
// ---------------------------------------------------------------------------

func (m *manager) runDiskChecks(env *environment) {
	if os.Getenv("SKIP_DF_COLLECTION") != "" {
		return
	}

	initDelay := time.NewTimer(10 * time.Second)
	select {
	case <-env.ctx.Done():
		if !initDelay.Stop() {
			<-initDelay.C
		}
		return
	case <-initDelay.C:
	}
	m.checkDisk(env)

	ticker := time.NewTicker(m.diskInterval)
	defer ticker.Stop()

	for {
		select {
		case <-env.ctx.Done():
			return
		case <-ticker.C:
			m.checkDisk(env)
		}
	}
}

func (m *manager) checkDisk(env *environment) {
	if env.ping(env.ctx) != nil {
		return
	}

	ctx, cancel := context.WithTimeout(env.ctx, 20*time.Second)
	defer cancel()

	resp, err := env.doRequest(ctx, "GET", "/system/df")
	if err != nil {
		return
	}
	defer resp.Body.Close()

	if resp.StatusCode/100 != 2 {
		io.Copy(io.Discard, resp.Body)
		return
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 10*1024*1024)) // 10MB cap
	if err != nil {
		return
	}

	// Also fetch /info for DriverStatus (percentage-based disk warnings)
	var infoBody json.RawMessage
	iCtx, iCancel := context.WithTimeout(env.ctx, 10*time.Second)
	defer iCancel()
	iResp, iErr := env.doRequest(iCtx, "GET", "/info")
	if iErr == nil {
		if iResp.StatusCode/100 == 2 {
			infoBody, _ = io.ReadAll(io.LimitReader(iResp.Body, 2*1024*1024)) // 2MB cap
		} else {
			io.Copy(io.Discard, iResp.Body)
		}
		iResp.Body.Close()
	}

	m.send(OutMessage{
		Type:  "disk_usage",
		EnvID: env.id,
		Data:  json.RawMessage(body),
		Info:  infoBody,
	})
}

// ---------------------------------------------------------------------------
// Environment lifecycle
// ---------------------------------------------------------------------------

func (m *manager) configure(msg InMessage) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if existing, ok := m.envs[msg.EnvID]; ok {
		existing.cancel()
		existing.closeTransports()
		delete(m.envs, msg.EnvID)
	}

	if msg.Config == nil {
		return
	}

	if msg.ConnectionType == "hawser-edge" {
		return
	}

	client, streamClient, transport, streamTransport, baseURL, err := buildClients(msg.Config)
	if err != nil {
		m.send(OutMessage{Type: "error", EnvID: msg.EnvID, Error: fmt.Sprintf("configure: %s", err)})
		return
	}

	ctx, cancel := context.WithCancel(context.Background())
	env := &environment{
		id:              msg.EnvID,
		name:            msg.Name,
		connectionType:  msg.ConnectionType,
		hawserToken:     msg.HawserToken,
		client:          client,
		streamClient:    streamClient,
		transport:       transport,
		streamTransport: streamTransport,
		baseURL:         baseURL,
		cancel:          cancel,
		ctx:             ctx,
	}

	m.envs[msg.EnvID] = env

	if enabled(msg.Metrics) {
		go m.runMetrics(env)
	}
	if enabled(msg.Events) {
		go m.runEvents(env)
	}
	go m.runDiskChecks(env)

	fmt.Fprintf(os.Stderr, "[collector] configured env %d (%s) type=%s base=%s metrics=%t events=%t\n", env.id, env.name, msg.ConnectionType, baseURL, enabled(msg.Metrics), enabled(msg.Events))
}

func (m *manager) remove(envID int) {
	m.mu.Lock()
	defer m.mu.Unlock()

	if env, ok := m.envs[envID]; ok {
		env.cancel()
		env.closeTransports()
		delete(m.envs, envID)
		delete(m.pollUntil, envID)
		fmt.Fprintf(os.Stderr, "[collector] removed env %d\n", envID)
	}
}

func (m *manager) shutdown() {
	m.mu.Lock()
	defer m.mu.Unlock()

	for id, env := range m.envs {
		env.cancel()
		env.closeTransports()
		delete(m.envs, id)
	}
	fmt.Fprintf(os.Stderr, "[collector] shutdown complete\n")
}

func (m *manager) setMetricsInterval(ms int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if ms > 0 {
		m.metricsInterval = time.Duration(ms) * time.Millisecond
		fmt.Fprintf(os.Stderr, "[collector] metrics interval set to %dms\n", ms)
	}
}

func (m *manager) setEventMode(mode string, pollMs int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if mode != "" {
		m.eventMode = mode
	}
	if pollMs > 0 {
		m.pollInterval = time.Duration(pollMs) * time.Millisecond
	}
	fmt.Fprintf(os.Stderr, "[collector] event mode=%s pollInterval=%dms\n", m.eventMode, m.pollInterval/time.Millisecond)
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

func main() {
	fmt.Fprintf(os.Stderr, "[collector] starting...\n")

	encoder := json.NewEncoder(os.Stdout)
	mgr := newManager(encoder)

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGTERM, syscall.SIGINT)

	go func() {
		<-sigCh
		fmt.Fprintf(os.Stderr, "[collector] received signal, shutting down\n")
		mgr.shutdown()
		os.Exit(0)
	}()

	mgr.send(OutMessage{Type: "ready"})

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 0, 64*1024), 10*1024*1024) // 64KB initial, grows to 10MB if needed

	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}

		var msg InMessage
		if err := json.Unmarshal(line, &msg); err != nil {
			fmt.Fprintf(os.Stderr, "[collector] invalid message: %s\n", err)
			continue
		}

		switch msg.Type {
		case "configure":
			mgr.configure(msg)
		case "remove":
			mgr.remove(msg.EnvID)
		case "set_metrics_interval":
			mgr.setMetricsInterval(msg.IntervalMs)
		case "set_event_mode":
			mgr.setEventMode(msg.Mode, msg.PollIntervalMs)
		case "shutdown":
			mgr.shutdown()
			os.Exit(0)
		default:
			fmt.Fprintf(os.Stderr, "[collector] unknown message type: %s\n", msg.Type)
		}
	}

	// stdin closed — parent process exited or pipe broke. Shut down cleanly
	// so Node.js can restart us if needed.
	if err := scanner.Err(); err != nil {
		fmt.Fprintf(os.Stderr, "[collector] stdin read error: %v\n", err)
	}
	fmt.Fprintf(os.Stderr, "[collector] stdin closed, exiting\n")
	mgr.shutdown()
}

func minDuration(a, b time.Duration) time.Duration {
	if a < b {
		return a
	}
	return b
}
