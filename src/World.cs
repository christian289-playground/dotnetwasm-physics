public sealed class Body
{
    public Shape Shape = null!;
    public Shape Envelope = null!;       // 자유 물체의 테두리 접촉용 외피
    public V X, Vel, Spin;
    public Q Rot = new(0, 0, 0, 1);
    public M R, InvI, Inertia, LocalI, LocalInv;
    public double Mass, InvMass;
    public bool Dynamic;                 // 고정 장치는 false
    public bool Hinged;                  // 시소 판: 축 회전 한 자유도만 남긴다
    public V HingeAxis;
    public Q Yaw;
    public double Angle;
    public bool Skip;                    // 시소 판과 닿지 않는 자기 받침
    public V Min, Max;                   // 고정 장치의 경계 상자
    public double Limit;                 // 이번 단계의 최대 이동 거리

    // 기록용
    public V StepImpulse;
    public bool Touched;
    public double FrameImpulse, TotalImpulse, PeakImpulse, MaxSpeed, StartY;
    public double HitTime = double.NaN, HitSpeed = double.NaN, HitDrop = double.NaN;

    public V Support(V d) => X + R * Shape.Support(R.Back(d));

    public void Refresh()
    {
        R = M.From(Rot);
        if (!Dynamic) return;
        if (Hinged) { InvI = M.Outer(HingeAxis, LocalInv.C.Z); return; }
        var t = R.Transpose();
        InvI = R * LocalInv * t;
        Inertia = R * LocalI * t;
    }

    public double Kinetic => Hinged
        ? .5 * LocalI.C.Z * Math.Pow(V.Dot(Spin, HingeAxis), 2)
        : .5 * Mass * V.Dot(Vel, Vel) + .5 * V.Dot(Spin, Inertia * Spin);
}

/// <summary>다음 단계의 초깃값으로 쓰는 접촉 충격량. 기록에도 함께 남겨 되감기가 정확히 이어지게 한다.</summary>
public struct Warm { public int Key; public bool Touching; public V Point, Normal, Friction; public double Push; }

internal readonly record struct Impact(double Time, V Point, double Impulse);

sealed class Contact
{
    public Body A = null!, B = null!;
    public int Key;
    public bool Continuing;
    public V N, T, S, Point;
    public V An, Bn, At, Bt, As, Bs;             // r × 축
    public V IAn, IBn, IAt, IBt, IAs, IBs;       // 관성 역행렬을 곱한 값
    public double Mn, Mt, Ms, Pn, Pt, Ps, Gap, Start, Before;
}

public sealed class World
{
    public const double H = 1.0 / 240;           // 물리 계산 간격
    const double Skin = .001;                    // 접촉으로 보는 간격 1 mm
    const double Rolling = .004;                 // 구름 저항 계수
    const int Iterations = 10;

    public readonly List<Body> Movers = [];
    public readonly List<Body> Statics = [];
    public double Gravity, Friction, Bounce, Time;
    public Warm[] Cache = new Warm[64];
    public int Cached;
    internal List<Impact>? Impacts;       // 행성 비교용 별도 세계는 효과를 기록하지 않는다.
    readonly List<Contact> pool = [];
    readonly Body wall = new();          // 네 수직 경계가 공유하는 고정 기준
    int used;
    static readonly V[] fa = new V[16], fb = new V[16], ca = new V[40], cb = new V[40];

    public void Step()
    {
        foreach (var m in Movers)
        {
            if (!m.Hinged) m.Vel.Y -= Gravity * H; else m.Spin *= 1 - .3 * H;
            m.StepImpulse = default; m.Touched = false;
            m.Limit = m.Vel.Length * H + (m.Spin.Length * m.Shape.Bound * H);
        }
        Detect();
        for (var i = 0; i < used; i++) Prepare(pool[i]);
        for (var i = 0; i < used; i++) { var c = pool[i]; Push(c, c.Pn, c.Pt, c.Ps); }
        for (var k = 0; k < Iterations; k++) for (var i = 0; i < used; i++) Solve(pool[i], true);
        for (var i = 0; i < used; i++)
        {
            var c = pool[i];
            c.Gap += Approach(c) * H;
            if (c.Pn > 0) c.A.Touched = c.B.Touched = true;
        }
        foreach (var m in Movers) Move(m);
        for (var k = 0; k < 3; k++) for (var i = 0; i < used; i++) Solve(pool[i], false);
        Restitute();
        Finish();
        Time += H;
    }

    static void Move(Body m)
    {
        if (m.Hinged)
        {
            m.Angle += V.Dot(m.Spin, m.HingeAxis) * H;
            m.Rot = m.Yaw * Q.Axis(new(0, 0, 1), m.Angle);
            m.Refresh();
            return;
        }
        m.X += m.Vel * H;
        var speed = m.Spin.Length;
        if (speed < 1e-9) return;
        var momentum = m.Inertia * m.Spin;
        m.Rot = (Q.Axis(m.Spin * (1 / speed), speed * H) * m.Rot).Unit();
        m.Refresh();
        if (!m.Touched) m.Spin = m.InvI * momentum;   // 공중에서는 각운동량 보존
    }

    void Finish()
    {
        if (Cache.Length < used) Array.Resize(ref Cache, used * 2);
        Cached = used;
        // Detect는 한 쌍의 접촉점을 연속으로 넣는다. 면 접촉도 한 번만, 충격량의 가중 중심에 표시한다.
        for (var i = 0; i < used;)
        {
            var key = pool[i].Key;
            var continuing = pool[i].Continuing;
            var center = default(V);
            double impulse = 0, fraction = 1;
            do
            {
                var c = pool[i];
                Cache[i++] = new()
                {
                    Key = key, Point = c.Point, Normal = c.N, Push = c.Pn, Friction = c.T * c.Pt + c.S * c.Ps,
                    Touching = c.Pn > 0 || (continuing && c.Gap <= 2 * Skin)
                };
                var p = c.N * c.Pn + c.T * c.Pt + c.S * c.Ps;
                c.A.StepImpulse -= p; c.B.StepImpulse += p;
                if (c.Pn <= 0) continue;
                Mark(c.A, c); Mark(c.B, c);
                Roll(c.A, c.Pn); Roll(c.B, c.Pn);
                if (continuing || Impacts == null) continue;
                var point = c.B.Dynamic ? c.Point : c.Point + c.N * (.5 * c.Start);
                center += point * c.Pn;
                impulse += c.Pn;
                fraction = Math.Min(fraction, ContactFraction(c));
            }
            while (i < used && pool[i].Key == key);
            if (impulse > 0) Impacts!.Add(new(Time + fraction * H, center * (1 / impulse), impulse));
        }
        foreach (var m in Movers)
        {
            // 공중에서는 등가속도 해와 정확히 같은 위치로 보정한다.
            if (!m.Touched && !m.Hinged) m.X.Y += .5 * Gravity * H * H;
            if (!m.Hinged) Placement.Contain(ref m.X, m.Envelope, m.R);
            var j = m.StepImpulse.Length;
            m.FrameImpulse += j; m.TotalImpulse += j;
            m.MaxSpeed = Math.Max(m.MaxSpeed, m.Vel.Length);
        }
    }

    static double ContactFraction(Contact c)
    {
        var travel = -c.Before * H;
        return travel > 0 ? Math.Clamp((c.Start - Skin) / travel, 0, 1) : 0;
    }

    void Mark(Body m, Contact c)
    {
        if (!m.Dynamic || m.Hinged || !double.IsNaN(m.HitTime)) return;
        var part = ContactFraction(c);
        m.HitTime = Time + part * H;
        m.HitDrop = m.StartY - m.X.Y;
        m.HitSpeed = Math.Abs(c.Before) - Gravity * Math.Abs(c.N.Y) * H * (1 - part);
    }

    static void Roll(Body m, double push)
    {
        if (!m.Dynamic || m.Hinged || m.Shape.Points != null) return;
        var speed = m.Spin.Length;
        if (speed < 1e-6) return;
        var axis = m.Spin * (1 / speed);
        var r = m.Shape.IsSphere ? m.Shape.Radius : Math.Max(m.Shape.R0, m.Shape.R1);
        m.Spin -= axis * Math.Min(speed, Rolling * r * push * V.Dot(axis, m.InvI * axis));
    }

    void Detect()
    {
        used = 0;
        for (var i = 0; i < Movers.Count; i++)
        {
            var m = Movers[i];
            if (!m.Hinged)
            {
                // 물체 쌍(0부터), 테두리(64부터), 장치(100부터)의 접촉 기록 키를 분리한다.
                int key = i * 256 + 64;
                Border(m, key,     new(1, 0, 0), Design.InnerX);
                Border(m, key + 1, new(-1, 0, 0), Design.InnerX);
                Border(m, key + 2, new(0, 0, 1), Design.InnerZ);
                Border(m, key + 3, new(0, 0, -1), Design.InnerZ);
            }
            for (var j = 0; j < Statics.Count; j++)
            {
                var s = Statics[j];
                if (m.Hinged && s.Skip) continue;
                var reach = m.Shape.Bound + m.Limit + Skin;
                double x = Math.Max(0, Math.Max(s.Min.X - m.X.X, m.X.X - s.Max.X)), y = Math.Max(0, Math.Max(s.Min.Y - m.X.Y, m.X.Y - s.Max.Y)), z = Math.Max(0, Math.Max(s.Min.Z - m.X.Z, m.X.Z - s.Max.Z));
                if (x * x + y * y + z * z < reach * reach) Collide(m, s, i * 256 + 100 + j);
            }
            for (var j = i + 1; j < Movers.Count; j++)
            {
                var o = Movers[j];
                var d = o.X - m.X;
                var reach = m.Shape.Bound + o.Shape.Bound + m.Limit + o.Limit + Skin;
                if (V.Dot(d, d) < reach * reach) Collide(m, o, i * 256 + j);
            }
        }
    }

    // 레일 위로 튀어 올라도 안쪽 면에 닿으면 다른 접촉과 같은 마찰·반발 해법을 쓴다.
    void Border(Body body, int key, V normal, double edge)
    {
        var shape = body.Envelope;
        var limit = Skin + body.Limit + .002;
        if (edge - V.Dot(body.X, normal) > shape.Bound + limit) return;
        var count = shape.Feature(body.R.Back(normal), fa, out _);
        for (var i = 0; i < count; i++)
        {
            var point = body.X + body.R * fa[i] + normal * shape.Radius;
            var gap = edge - V.Dot(point, normal);
            if (gap < limit) Add(body, wall, key, point + normal * (.5 * gap), normal, gap);
        }
    }

    void Collide(Body A, Body B, int key)
    {
        var limit = Skin + A.Limit + B.Limit + .002;
        var n = (B.X - A.X).Unit();
        for (var i = 0; i < Cached; i++) if (Cache[i].Key == key) { n = Cache[i].Normal; break; }
        var gap = Gjk.Distance(A, B, limit, ref n, out var pa, out var pb);
        if (gap > limit) return;
        var before = used;
        if (!A.Shape.IsSphere && !B.Shape.IsSphere)
        {
            var na = A.Shape.Feature(A.R.Back(n), fa, out var la);
            var nb = B.Shape.Feature(B.R.Back(-n), fb, out var lb);
            for (var i = 0; i < na; i++) fa[i] = A.X + A.R * fa[i];
            for (var i = 0; i < nb; i++) fb[i] = B.X + B.R * fb[i];
            V wa = A.R * la, wb = B.R * lb;
            if (na > 2 && V.Dot(wa, n) > .999) Clip(fb, nb, fa, na, wa, wa, A, B, key, limit);
            else if (nb > 2 && V.Dot(wb, n) < -.999) Clip(fa, na, fb, nb, wb, -wb, A, B, key, limit);
            else if (na == 2 && nb == 2) Edges(n, A, B, key, limit);
        }
        if (used == before) Add(A, B, key, (pa + pb) * .5, n, gap);
    }

    /// <summary>맞은편 면을 기준 면의 옆 평면들로 잘라 접촉점을 만든다.</summary>
    void Clip(V[] points, int n, V[] face, int sides, V up, V normal, Body A, Body B, int key, double limit)
    {
        V[] from = ca, to = cb;
        Array.Copy(points, from, n);
        for (var i = 0; i < sides && n > 0; i++)
        {
            var edge = face[(i + 1) % sides] - face[i];
            var side = V.Cross(edge, up).Unit();
            var plane = V.Dot(side, face[i]) + 1e-4;
            var kept = 0;
            for (var j = 0; j < n; j++)
            {
                if (n == 2 && j == 1)
                {
                    if (V.Dot(side, from[1]) <= plane) to[kept++] = from[1];
                    break;
                }
                V p = from[j], q = from[(j + 1) % n];
                double dp = V.Dot(side, p) - plane, dq = V.Dot(side, q) - plane;
                if (dp <= 0) to[kept++] = p;
                if (dp * dq < 0 && n > 1) to[kept++] = p + (q - p) * (dp / (dp - dq));
            }
            (from, to) = (to, from);
            n = kept;
        }
        for (var i = 0; i < n; i++)
        {
            var gap = V.Dot(from[i] - face[0], up);
            if (gap < limit) Add(A, B, key, from[i] - up * (gap * .5), normal, gap);
        }
    }

    /// <summary>나란한 두 모선(원통끼리)은 겹친 구간의 양 끝에서 접촉한다.</summary>
    void Edges(V n, Body A, Body B, int key, double limit)
    {
        V u = fa[1] - fa[0], w = fb[1] - fb[0];
        var length = u.Length;
        u *= 1 / length;
        if (Math.Abs(V.Dot(u, w.Unit())) < .9995) return;
        double s = V.Dot(fb[0] - fa[0], u), t = V.Dot(fb[1] - fa[0], u);
        double low = Math.Max(0, Math.Min(s, t)), high = Math.Min(length, Math.Max(s, t));
        if (high <= low) return;
        for (var i = 0; i < 2; i++)
        {
            var at = i == 0 ? low : high;
            V p = fa[0] + u * at, q = fb[0] + w * ((at - s) / (t - s));
            var gap = V.Dot(q - p, n);
            if (gap < limit) Add(A, B, key, (p + q) * .5, n, gap);
        }
    }

    void Add(Body A, Body B, int key, V point, V n, double gap)
    {
        if (used == pool.Count) pool.Add(new());
        var c = pool[used++];
        c.A = A; c.B = B; c.Key = key; c.N = n; c.Point = point; c.Gap = c.Start = gap;
        c.T = (Math.Abs(n.Y) < .8 ? V.Cross(n, new(0, 1, 0)) : V.Cross(n, new(1, 0, 0))).Unit();
        c.S = V.Cross(n, c.T);
        c.Pn = c.Pt = c.Ps = 0;
        c.Continuing = false;
        var near = 4e-4;                          // 2 cm 이내의 이전 접촉을 이어 쓴다
        var match = -1;
        for (var i = 0; i < Cached; i++)
        {
            if (Cache[i].Key != key) continue;
            // 이 쌍의 첫 점은 캐시가 소모되기 전이므로, 굴러서 점이 바뀌어도 접촉을 이어 간다.
            c.Continuing |= Cache[i].Touching;
            var d = Cache[i].Point - point;
            var d2 = V.Dot(d, d);
            if (d2 < near) { near = d2; match = i; }
        }
        if (match < 0) return;
        ref var old = ref Cache[match];
        if (V.Dot(old.Normal, n) < .9) return;
        c.Pn = old.Push; c.Pt = V.Dot(old.Friction, c.T); c.Ps = V.Dot(old.Friction, c.S);
        old.Key = -1;                             // 두 점이 같은 충격량을 물려받지 않게 한다
    }

    static void Prepare(Contact c)
    {
        V ra = c.Point - c.A.X, rb = c.Point - c.B.X;
        var m = c.A.InvMass + c.B.InvMass;
        c.An = V.Cross(ra, c.N); c.Bn = V.Cross(rb, c.N); c.IAn = c.A.InvI * c.An; c.IBn = c.B.InvI * c.Bn;
        c.At = V.Cross(ra, c.T); c.Bt = V.Cross(rb, c.T); c.IAt = c.A.InvI * c.At; c.IBt = c.B.InvI * c.Bt;
        c.As = V.Cross(ra, c.S); c.Bs = V.Cross(rb, c.S); c.IAs = c.A.InvI * c.As; c.IBs = c.B.InvI * c.Bs;
        c.Mn = 1 / (m + V.Dot(c.An, c.IAn) + V.Dot(c.Bn, c.IBn) + 1e-12);
        c.Mt = 1 / (m + V.Dot(c.At, c.IAt) + V.Dot(c.Bt, c.IBt) + 1e-12);
        c.Ms = 1 / (m + V.Dot(c.As, c.IAs) + V.Dot(c.Bs, c.IBs) + 1e-12);
        c.Before = Approach(c);
    }

    static double Approach(Contact c) => V.Dot(c.B.Vel - c.A.Vel, c.N) + V.Dot(c.B.Spin, c.Bn) - V.Dot(c.A.Spin, c.An);

    static void Push(Contact c, double n, double t, double s)
    {
        var p = c.N * n + c.T * t + c.S * s;
        c.A.Vel -= p * c.A.InvMass; c.B.Vel += p * c.B.InvMass;
        c.A.Spin -= c.IAn * n + c.IAt * t + c.IAs * s;
        c.B.Spin += c.IBn * n + c.IBt * t + c.IBs * s;
    }

    void Solve(Contact c, bool settle)
    {
        var gap = c.Gap - Skin;
        var bias = gap > 0 ? gap / H : settle ? Math.Max(-2, .2 * (gap + 2e-4 < 0 ? gap + 2e-4 : 0) / H) : 0;
        var pn = Math.Max(0, c.Pn - c.Mn * (Approach(c) + bias));
        var dn = pn - c.Pn;
        c.Pn = pn;
        if (dn != 0) Push(c, dn, 0, 0);
        if (pn == 0 && c.Pt == 0 && c.Ps == 0) return;
        var slip = c.B.Vel - c.A.Vel;
        var pt = c.Pt - c.Mt * (V.Dot(slip, c.T) + V.Dot(c.B.Spin, c.Bt) - V.Dot(c.A.Spin, c.At));
        var ps = c.Ps - c.Ms * (V.Dot(slip, c.S) + V.Dot(c.B.Spin, c.Bs) - V.Dot(c.A.Spin, c.As));
        double grip = Friction * pn, size = Math.Sqrt(pt * pt + ps * ps);
        if (size > grip) { pt *= grip / size; ps *= grip / size; }
        double dt = pt - c.Pt, ds = ps - c.Ps;
        c.Pt = pt; c.Ps = ps;
        Push(c, 0, dt, ds);
    }

    void Restitute()
    {
        if (Bounce <= 0) return;
        var threshold = Math.Max(.04, 4 * Gravity * H);
        for (var k = 0; k < 6; k++)
            for (var i = 0; i < used; i++)
            {
                var c = pool[i];
                if (c.Pn <= 0 || c.Before > -threshold) continue;
                var pn = Math.Max(0, c.Pn - c.Mn * (Approach(c) + Bounce * c.Before));
                var dn = pn - c.Pn;
                c.Pn = pn;
                Push(c, dn, 0, 0);
            }
    }

    // 낙하 물체끼리는 이미 평면에서 분리했으므로 장치와의 입체 간격만 확인한다.
    internal bool BlocksRelease(Body item, Body? board)
    {
        foreach (var part in Statics)
            if (Placement.TooClose(item, part)) return true;
        return board != null && Placement.TooClose(item, board);
    }
}
