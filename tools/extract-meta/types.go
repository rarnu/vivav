package main

type ImportMeta struct {
	Path string `json:"path"`
	Name string `json:"name"` // declared package name (alias omitted in Go import when same)
}

type EnumOptMeta struct {
	Value  string `json:"value"`
	Label  string `json:"label"`
	GoExpr string `json:"goExpr"`
}

type ValueTypeMeta struct {
	Kind       string         `json:"kind"`
	Multiline  bool           `json:"multiline,omitempty"`
	Options    []EnumOptMeta  `json:"options,omitempty"`
	ItemFields []PropMeta     `json:"itemFields,omitempty"`
}

type DependsMeta struct {
	Key    string `json:"key"`
	Truthy *bool  `json:"truthy,omitempty"`
	Equals any    `json:"equals,omitempty"`
}

type PropMeta struct {
	Key         string        `json:"key"`
	Label       string        `json:"label"`
	Category    string        `json:"category"`
	Description string        `json:"description,omitempty"`
	Type        ValueTypeMeta `json:"type"`
	Default     any           `json:"default"`
	GoKind      string        `json:"goKind,omitempty"` // rune
	Source      string        `json:"source"`          // ctorParam | specField | handleChain | stateField | specSlot | boxMethod
	ParamIndex  int           `json:"paramIndex,omitempty"`
	FieldName   string        `json:"fieldName,omitempty"`
	MethodName  string        `json:"methodName,omitempty"`
	BoxMethod   string        `json:"boxMethod,omitempty"` // for boxMethod pool: method symbol name
	MethodPairIndex int         `json:"methodPairIndex,omitempty"`
	NoArgMethod   bool          `json:"noArgMethod,omitempty"` // 1 or 2 for 2-arg handleChain methods
	GoTypeStr   string        `json:"goTypeStr,omitempty"` // Go type for slice literal (e.g. []string or []ui.TableColumn)
	OptionCall  string        `json:"optionCall,omitempty"` // e.g. MaxLength({value})
	SlotID      string        `json:"slotId,omitempty"`     // for specSlot field closures
	DependsOn   *DependsMeta  `json:"dependsOn,omitempty"`
	AlwaysEmit  bool          `json:"alwaysEmit,omitempty"`
	Hidden      bool          `json:"hidden,omitempty"`
}

type SlotMeta struct {
	ID           string `json:"id"`
	Label        string `json:"label"`
	DefaultMode  string `json:"defaultMode"` // flow or absolute
	Direction    string `json:"direction"`   // column or row
	DynamicGroup string `json:"dynamicGroup,omitempty"`
}

type EventMeta struct {
	ID            string `json:"id"`
	Label         string `json:"label"`
	DefaultSuffix string `json:"defaultSuffix"`
	Kind          string `json:"kind"` // boxChain | handleMethod | resultBool
	Expr          string `json:"expr"` // contains {handle} for handle field expr, {res} for result var, b. for box
	Unpack        bool   `json:"unpack,omitempty"`
	UnpackNames   []string `json:"unpackNames,omitempty"`
	OkName        string `json:"okName,omitempty"`
	IndexExpr     string `json:"indexExpr,omitempty"`
	TextExpr      string `json:"textExpr,omitempty"`
	TextExprFieldProp string `json:"textExprFieldProp,omitempty"` // if set, {f} in TextExpr replaced by m.<resolved field>
	ValueExpr     string `json:"valueExpr,omitempty"`
	Description   string `json:"description,omitempty"`
	HandlerSig    string `json:"handlerSig,omitempty"` // for callback events: params signature e.g. "rows []int, to int"
	HandlerTypes  []string `json:"handlerTypes,omitempty"`
	CallbackTpl   string `json:"callbackTpl,omitempty"` // closure assignment template with {call} and {stateField} tokens
}

type ArgPlan struct {
	ParamIndex int    `json:"paramIndex,omitempty"`
	Kind       string `json:"kind"`
	// prop: ctor param prop; stateRef: &m.<stateField>; openRef: &m.<openField>;
	// handleRef: m.<handleField> (*Handle arg to View); fieldHandle: m.<fieldHelper> (*ui.Field);
	// ptrFloat: &m.<bindField> (float32/float64); ptrInt: &m.<bindField> (int); ptrTime: &m.<bindField> (time.Time);
	// ptrTimepicker: &m.<bindField> (timepicker.Value); sliceBind: m.<sliceField> ([]string from stringList prop);
	// spec: Spec struct literal; slotClosure: func(){...} slot; menuClosure: func(items *ui.MenuItems);
	// rowClosure: List row func(ListRow); treeLabel: Label func(i int) string; treeContent: Content func(i int);
	// anchorBox: anchor target Box expr (vBox by nodeRef or fallback); labelFunc: vivavStringLabel;
	// lenExpr: len(m.<sliceField>); constExpr: literal Expr; valueChain: value struct via pkg.New() chain
	PropKey       string `json:"propKey,omitempty"`
	PropKey2      string `json:"propKey2,omitempty"`
	SlotID        string `json:"slotId,omitempty"`
	SpecTypeGo    string `json:"specTypeGo,omitempty"` // qualified e.g. "card.Spec" or "ui.AlertDialogSpec"
	SpecPtr       bool   `json:"specPtr,omitempty"`
	FieldNameProp string `json:"fieldNameProp,omitempty"` // prop key holding helper field var name
	AnchorField   string `json:"anchorField,omitempty"`
	Expr          string `json:"expr,omitempty"`
}

type ExtraFieldMeta struct {
	PropKey     string `json:"propKey"`     // synthetic prop whose value is custom field name (empty -> default)
	DefaultName string `json:"defaultName"` // suffix e.g. "Field" appended to node.name when prop empty
	GoType      string `json:"goType"`      // e.g. "*ui.Field", "time.Time", "timepicker.Value"
	InitKind    string `json:"initKind"`    // fieldHandle | timeNow | timepickerDefault | sliceString | ptrStructZero
	ValueProp   string `json:"valueProp,omitempty"` // prop providing initial value (stringList or number)
}

type StateFieldMeta struct {
	FieldNameProp string   `json:"fieldNameProp"` // usually "stateField"
	GoType        string   `json:"goType"`       // e.g. "ui.ListState" (non-pointer model field) or handle ptr type
	InitMode      string   `json:"initMode"`     // handleCtor | structFields
	CtorExpr      string   `json:"ctorExpr,omitempty"` // e.g. "rate.New()" (may contain {fieldVar} for *ui.Field ctor arg)
	HandleTypeGo  string   `json:"handleTypeGo,omitempty"` // for handleCtor: pointer type e.g. "*rate.Rate"
}

type EntryMeta struct {
	CatalogID       string          `json:"catalogId"`
	Title           string          `json:"title"`
	TitleZh         string          `json:"titleZh"`
	Category        string          `json:"category"`
	SummaryZh       string          `json:"summaryZh"`
	SourceFile      string          `json:"sourceFile"`
	Kind            string          `json:"kind"` // handleView | funcBox | resultBox | boolCall | recipe
	Placement       string          `json:"placement"` // child | formOverlay
	FuncPkgPath     string          `json:"funcPkgPath,omitempty"`
	FuncPkgName     string          `json:"funcPkgName,omitempty"`
	FuncName        string          `json:"funcName,omitempty"`
	HandleTypeGo    string          `json:"handleTypeGo,omitempty"` // pointer type string for field decl e.g. "*rate.Rate"
	HandleCtor      string          `json:"handleCtor,omitempty"`   // e.g. "rate.New()", "inputgroup.New({field})"
	HandleCtorNeedsField bool       `json:"handleCtorNeedsField,omitempty"`
	ResultBoxField  string          `json:"resultBoxField,omitempty"`
	ResultVar       string          `json:"resultVar,omitempty"`
	ReturnKind      string          `json:"returnKind"` // box | resultBox | boolCall | void
	SpecTypeGo      string          `json:"specTypeGo,omitempty"`
	SpecTypePkgPath string          `json:"specTypePkgPath,omitempty"`
	SpecTypePkgName string          `json:"specTypePkgName,omitempty"`
	SpecTypeName    string          `json:"specTypeName,omitempty"`
	NativeSkip      bool            `json:"nativeSkip,omitempty"` // already mapped by CORE_SPECS
	Imports         []ImportMeta    `json:"imports"`
	Args            []ArgPlan       `json:"args,omitempty"`
	Props           []PropMeta      `json:"props"`
	StateFields     []StateFieldMeta `json:"stateFields,omitempty"`
	Slots           []SlotMeta      `json:"slots,omitempty"`
	Events          []EventMeta     `json:"events"`
	DefaultEvent    string          `json:"defaultEvent,omitempty"`
	ExtraFields     []ExtraFieldMeta `json:"extraFields,omitempty"`
	RowItemsProp    string          `json:"rowItemsProp,omitempty"` // for List-like row template data slice
	RowItemsField   string          `json:"rowItemsField,omitempty"` // model field name suffix for []string rows
	Reason          string          `json:"reason,omitempty"`     // when Kind == recipe, why not native
	BoxCandidates   []string        `json:"boxCandidates,omitempty"` // candidate Box chain methods to probe
	ProbedBoxProps  []string        `json:"probedBoxProps,omitempty"` // Box chain methods verified by attrprobe
}

type MetaFile struct {
	VivaCommit string      `json:"vivaCommit"`
	Entries    []EntryMeta `json:"entries"`
}
