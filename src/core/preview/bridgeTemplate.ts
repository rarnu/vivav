export interface BridgeTemplateOptions {
  pkgName: string;
  structName: string;
  isMainPkg: boolean;
  includeMain: boolean;
}

export function buildOverlayPackageFile(opts: BridgeTemplateOptions): string {
  const mainFn = opts.includeMain
    ? `\nfunc main() {\n\tRunVivavBridge(New${opts.structName}())\n}\n`
    : '';
  return `package ${opts.pkgName}

import (
	"encoding/binary"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/png"
	"io"
	"bytes"
	"net"
	"os"
	"time"

	"github.com/vivaui/viva/app"
	"github.com/vivaui/viva/gfx"
	"github.com/vivaui/viva/headless"
	"github.com/vivaui/viva/ui"
	"github.com/vivaui/viva/ui/desktop"
)

var VivavNodeBoxes = map[string]ui.Box{}
var VivavSlotBoxes = map[string]ui.Box{}
var VivavPreviewOpens = make([]bool, 256)

type vivavPageAPI interface {
	AppConfig() app.Config
	PageConfig() ui.PageConfig
}

type vivavRect struct {
	X float32 \`json:"x"\`
	Y float32 \`json:"y"\`
	W float32 \`json:"w"\`
	H float32 \`json:"h"\`
}

type vivavLayoutProb struct {
	Kind string \`json:"kind"\`
	Text string \`json:"text"\`
	X float32 \`json:"x"\`
	Y float32 \`json:"y"\`
	W float32 \`json:"w"\`
	H float32 \`json:"h"\`
}

type vivavFrame struct {
	Png string \`json:"pngBase64"\`
	Width int \`json:"width"\`
	Height int \`json:"height"\`
	NodeBounds map[string]vivavRect \`json:"nodeBounds"\`
	SlotSurfaces map[string]vivavRect \`json:"slotSurfaces"\`
	Texts []string \`json:"texts"\`
	LayoutProblems []vivavLayoutProb \`json:"layoutProblems,omitempty"\`
}

type vivavReq struct {
	ID uint64 \`json:"id"\`
	Cmd string \`json:"cmd"\`
	Action string \`json:"action"\`
	X float32 \`json:"x"\`
	Y float32 \`json:"y"\`
	DX float32 \`json:"dx"\`
	DY float32 \`json:"dy"\`
	Key string \`json:"key"\`
	Text string \`json:"text"\`
	Width int \`json:"width"\`
	Height int \`json:"height"\`
	Theme string \`json:"theme"\`
}

type vivavResp struct {
	ID uint64 \`json:"id"\`
	OK bool \`json:"ok"\`
	Error string \`json:"error,omitempty"\`
	Type string \`json:"type,omitempty"\`
	Token string \`json:"token,omitempty"\`
	Frame *vivavFrame \`json:"frame,omitempty"\`
}

func vivavWriteMsg(w io.Writer, v any) error {
	data, err := json.Marshal(v)
	if err != nil { return err }
	var hdr [4]byte
	binary.LittleEndian.PutUint32(hdr[:], uint32(len(data)))
	if _, err := w.Write(hdr[:]); err != nil { return err }
	_, err = w.Write(data)
	return err
}

func vivavReadMsg(r io.Reader, v any) error {
	var hdr [4]byte
	if _, err := io.ReadFull(r, hdr[:]); err != nil { return err }
	length := binary.LittleEndian.Uint32(hdr[:])
	if length > 128*1024*1024 { return fmt.Errorf("frame too large: %d", length) }
	buf := make([]byte, length)
	if _, err := io.ReadFull(r, buf); err != nil { return err }
	return json.Unmarshal(buf, v)
}

func vivavCapture(s *headless.Session) (*vivavFrame, error) {
	if err := s.Frame(); err != nil {
		return nil, fmt.Errorf("paint frame: %w", err)
	}
	img, err := s.Image()
	if err != nil {
		return nil, fmt.Errorf("render image: %w", err)
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil { return nil, err }
	f := &vivavFrame{
		Png: base64.StdEncoding.EncodeToString(buf.Bytes()),
		Width: img.Bounds().Dx(), Height: img.Bounds().Dy(),
		NodeBounds: map[string]vivavRect{},
		SlotSurfaces: map[string]vivavRect{},
	}
	// Read Box.Rect() right after completed layout/paint, before next declaration reuses nodes.
	for id, b := range VivavNodeBoxes {
		if !b.Valid() { continue }
		r := b.Rect()
		f.NodeBounds[id] = vivavRect{X: r.X, Y: r.Y, W: r.Width, H: r.Height}
	}
	for key, b := range VivavSlotBoxes {
		if !b.Valid() { continue }
		r := b.Rect()
		f.SlotSurfaces[key] = vivavRect{X: r.X, Y: r.Y, W: r.Width, H: r.Height}
	}
	snap := s.Snapshot()
	f.Width = snap.Width
	f.Height = snap.Height
	for _, t := range snap.Texts {
		if t.Value != "" { f.Texts = append(f.Texts, t.Value) }
	}
	return f, nil
}

func vivavLayoutProblems(s *headless.Session) []vivavLayoutProb {
	probs := headless.CheckLayout(s.Snapshot())
	out := make([]vivavLayoutProb, 0, len(probs))
	for _, p := range probs {
		out = append(out, vivavLayoutProb{Kind: string(p.Kind), Text: p.Text, X: p.Bounds.X, Y: p.Bounds.Y, W: p.Bounds.Width, H: p.Bounds.Height})
	}
	return out
}

func vivavDoReq(s *headless.Session, req vivavReq) (resp vivavResp) {
	resp.ID = req.ID
	defer func() {
		if r := recover(); r != nil {
			resp.OK = false
			resp.Error = fmt.Sprintf("panic: %v", r)
			resp.Frame = nil
		}
	}()
	switch req.Cmd {
	case "frame":
	case "resize":
		if err := s.Resize(req.Width, req.Height); err != nil {
			resp.Error = err.Error(); return resp
		}
	case "appearance":
		switch req.Theme {
		case "dark": s.SetSystemAppearance(app.AppearanceDark)
		case "light": s.SetSystemAppearance(app.AppearanceLight)
		default: s.SetSystemAppearance(app.AppearanceUnknown)
		}
	case "input":
		var err error
		switch req.Action {
		case "move": err = s.Move(req.X, req.Y)
		case "click": err = s.Click(req.X, req.Y)
		case "dblclick": err = s.DoubleClick(req.X, req.Y)
		case "rightclick": err = s.RightClick(req.X, req.Y)
		case "down": err = s.Press(req.X, req.Y)
		case "up": err = s.Release(req.X, req.Y)
		case "type": err = s.Type(req.Text)
		case "key": err = s.Keys(req.Key)
		case "keydown": err = s.KeyDown(req.Key)
		case "keyup": err = s.KeyUp(req.Key)
		case "scroll":
			err = s.Scroll(gfx.ScrollEvent{X: req.X, Y: req.Y, DeltaX: req.DX, DeltaY: req.DY})
		}
		if err != nil { resp.Error = err.Error(); return resp }
	case "layoutCheck":
		// Frame computed below; attach problems onto it.
	default:
		resp.Error = "unknown command: " + req.Cmd
		return resp
	}
	f, err := vivavCapture(s)
	if err != nil {
		resp.Error = err.Error()
		return resp
	}
	if req.Cmd == "layoutCheck" {
		f.LayoutProblems = vivavLayoutProblems(s)
	}
	resp.OK = true
	resp.Frame = f
	return resp
}

func RunVivavBridge(f vivavPageAPI) {
	port := os.Getenv("VIVAV_PREVIEW_PORT")
	token := os.Getenv("VIVAV_PREVIEW_TOKEN")
	if port == "" { fmt.Fprintln(os.Stderr, "missing VIVAV_PREVIEW_PORT"); os.Exit(2) }
	var conn net.Conn
	var err error
	for attempt := 0; attempt < 30; attempt++ {
		conn, err = net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", port), 2*time.Second)
		if err == nil { break }
		time.Sleep(100 * time.Millisecond)
	}
	if err != nil { fmt.Fprintln(os.Stderr, "preview connect failed:", err); os.Exit(2) }
	defer conn.Close()

	if err := vivavWriteMsg(conn, vivavResp{Type: "hello", Token: token, OK: true}); err != nil { return }

	cfg := f.AppConfig()
	p := ui.NewPage(f.PageConfig())
	dcfg := desktop.Configure(p, cfg)
	session, err := headless.Open(dcfg, nil, headless.Options{Scale: 1})
	if err != nil {
		_ = vivavWriteMsg(conn, vivavResp{ID: 0, OK: false, Error: "headless.Open: " + err.Error()})
		return
	}
	defer session.Close()

	for {
		var req vivavReq
		if err := vivavReadMsg(conn, &req); err != nil { return }
		if req.Cmd == "quit" {
			_ = vivavWriteMsg(conn, vivavResp{ID: req.ID, OK: true})
			return
		}
		resp := vivavDoReq(session, req)
		if err := vivavWriteMsg(conn, resp); err != nil { return }
	}
}
` + mainFn;
}

