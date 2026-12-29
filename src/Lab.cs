using System.Globalization;
using System.Runtime.InteropServices.JavaScript;
using System.Text;

/// <summary>GLB에서 읽은 물체 하나: 질량 특성과 맞춘 충돌체, 배치.</summary>
sealed class Model
{
    public string Name = "", Kind = "";
    public Shape Shape = null!;
    public double Mass;
    public V Center;                     // GLB 원점에서 질량중심까지
    public M Inertia;
    public bool On, Lay;
    public double X, Z, Yaw;
}

sealed class Frame
{
    public double Time, Gravity;
    public double[] State = [];
    public Warm[] Warm = [];
}

/// <summary>화면과 연결되는 실험 상태. 계산, 기록, 되감기, 비교를 모두 여기서 맡는다.</summary>
public static partial class Lab
{
    const int Stride = 21, Metrics = 5, Limit = 4800;     // 1/120초 × 40초
    const double FrameTime = 1.0 / 120;
    static readonly List<Model> models = [];
    static readonly Fixture[] fixtures = new Fixture[4];
    static double gravity = 9.80665, friction = .5, bounce = .4, height = 1.2, remainder;
    static World world = new();
    static Body?[] bodies = [];
    static Body? plank;
    static readonly List<Frame> frames = [];
    static int cursor;
    static Frame[] pinned = [];
    static double PostHeight => Math.Ceiling((height + .3) * 2) / 2;

    /// <summary>GLB 정점과 KHR_physics_rigid_bodies 값(부품마다 질량, 중심 3, 관성 3)을 받아 충돌체를 맞춘다.</summary>
    [JSExport]
    public static double[] AddModel(string name, string kind, double[] points, double[] motions)
    {
        V min = new(9, 9, 9), max = new(-9, -9, -9);
        for (var i = 0; i < points.Length; i += 3)
        {
            min = new(Math.Min(min.X, points[i]), Math.Min(min.Y, points[i + 1]), Math.Min(min.Z, points[i + 2]));
            max = new(Math.Max(max.X, points[i]), Math.Max(max.Y, points[i + 1]), Math.Max(max.Z, points[i + 2]));
        }
        V size = max - min, middle = (min + max) * .5;
        var model = new Model { Name = name, Kind = kind };
        for (var i = 0; i < motions.Length; i += 7)
        {
            model.Mass += motions[i];
            model.Center += new V(motions[i + 1], motions[i + 2], motions[i + 3]) * motions[i];
        }
        model.Center *= 1 / model.Mass;
        // 골프공 자료의 중심 (0,0,0)은 공 표면이므로 기하 중심을 쓴다.
        if (kind == "sphere") model.Center = middle;
        for (var i = 0; i < motions.Length; i += 7)
        {
            model.Inertia += M.Diagonal(motions[i + 4], motions[i + 5], motions[i + 6]);
            if (kind != "sphere") model.Inertia += M.Shift(motions[i], new V(motions[i + 1], motions[i + 2], motions[i + 3]) - model.Center);
        }
        double r0 = 0, r1 = 0, error = 0;
        V axis = middle;
        if (kind == "frustum")
        {
            (r0, axis) = Ring(points, min.Y, min.Y + size.Y * .06);
            (r1, _) = Ring(points, max.Y - size.Y * .06, max.Y);
        }
        else if (kind == "cylinder") r0 = r1 = Math.Max(size.X, size.Z) / 2;
        else if (kind == "sphere") r0 = r1 = (size.X + size.Y + size.Z) / 6;
        model.Shape = kind switch
        {
            "sphere" => Shape.Sphere(default, r0),
            "box" => Shape.Box(min - model.Center, max - model.Center),
            _ => Shape.Frustum(new V(axis.X, min.Y, axis.Z) - model.Center, r0, r1, size.Y)
        };
        // 충돌체 밖으로 나온 정점의 최대 거리
        if (kind != "box")
            for (var i = 0; i < points.Length; i += 3)
            {
                double x = points[i] - axis.X, y = points[i + 1], z = points[i + 2] - axis.Z, r = Math.Sqrt(x * x + z * z);
                error = Math.Max(error, kind == "sphere" ? Math.Sqrt(r * r + (y - middle.Y) * (y - middle.Y)) - r0 : r - (r0 + (r1 - r0) * (y - min.Y) / size.Y));
            }
        models.Add(model);
        return [model.Mass, size.X, size.Y, size.Z, r0, r1, error * 1000];
    }

    static (double, V) Ring(double[] p, double low, double high)
    {
        double x0 = 9, x1 = -9, z0 = 9, z1 = -9;
        for (var i = 0; i < p.Length; i += 3)
        {
            if (p[i + 1] < low || p[i + 1] > high) continue;
            x0 = Math.Min(x0, p[i]); x1 = Math.Max(x1, p[i]); z0 = Math.Min(z0, p[i + 2]); z1 = Math.Max(z1, p[i + 2]);
        }
        return ((x1 - x0 + z1 - z0) / 4, new((x0 + x1) / 2, 0, (z0 + z1) / 2));
    }

    /// <summary>중력, 마찰, 반발은 실행 중에도 그 시점부터 적용된다.</summary>
    [JSExport]
    public static void SetWorld(double g, double mu, double e)
    {
        gravity = g; friction = mu; bounce = e;
        Apply(world);
    }

    static void Apply(World w)
    {
        // 자유낙하 이론값은 낙하 내내 중력이 같을 때만 비교한다.
        if (w.Time > 0 && w.Gravity != gravity)
            foreach (var m in w.Movers) if (double.IsNaN(m.HitTime)) m.StartY = double.NaN;
        w.Gravity = gravity; w.Friction = friction; w.Bounce = bounce;
    }

    [JSExport] public static void SetHeight(double value) => height = value;

    [JSExport]
    public static void SetBody(int i, bool on, double x, double z, double yaw, bool lay)
    {
        var m = models[i];
        m.On = on; m.X = x; m.Z = z; m.Yaw = yaw * Math.PI / 180; m.Lay = lay;
    }

    [JSExport]
    public static void SetFixture(int kind, bool on, double x, double z, double yaw, double p1, double p2, double p3) =>
        fixtures[kind] = new() { On = on, X = x, Z = z, Yaw = yaw * Math.PI / 180, P1 = p1, P2 = p2, P3 = p3 };

    [JSExport] public static string Script(int kind) => Design.Script(kind, fixtures[kind == Design.Plank ? Design.Seesaw : kind], PostHeight);

    /// <summary>Sculta가 만든 정점(Y축 위)이 충돌체 바깥으로 벗어난 최대 거리(mm).</summary>
    [JSExport]
    public static double Deviation(int kind, double[] points)
    {
        var f = fixtures[kind == Design.Plank ? Design.Seesaw : kind];
        var shapes = kind == Design.Plank ? [Design.PlankShape(f)] : Design.Colliders(kind, f, PostHeight);
        var pieces = shapes.Select(s => new Body { Shape = s, R = M.Diagonal(1, 1, 1) }).ToArray();
        var probe = new Body { Shape = Shape.Sphere(default, 1e-9), R = M.Diagonal(1, 1, 1) };
        var worst = 0.0;
        for (var i = 0; i < points.Length; i += 3)
        {
            probe.X = new(points[i], points[i + 1], points[i + 2]);
            var least = 9.0;
            foreach (var p in pieces)
            {
                var n = (probe.X - p.X).Unit();
                least = Math.Min(least, Gjk.Distance(p, probe, 9, ref n, out _, out _));
            }
            worst = Math.Max(worst, least);
        }
        return worst * 1000;
    }

    static (World, Body?[], Body?) Build()
    {
        var w = new World();
        Body? board = null;
        for (var kind = 0; kind < 4; kind++)
        {
            var f = fixtures[kind];
            if (kind != Design.Deck && !f.On) continue;
            var yaw = Q.Axis(new(0, 1, 0), f.Yaw);
            foreach (var shape in Design.Colliders(kind, f, PostHeight))
            {
                var s = new Body { Shape = shape, X = new(f.X, 0, f.Z), Rot = yaw, Skip = kind == Design.Seesaw };
                s.Refresh();
                s.Min = new(s.Support(new(-1, 0, 0)).X, s.Support(new(0, -1, 0)).Y, s.Support(new(0, 0, -1)).Z);
                s.Max = new(s.Support(new(1, 0, 0)).X, s.Support(new(0, 1, 0)).Y, s.Support(new(0, 0, 1)).Z);
                w.Statics.Add(s);
            }
            if (kind != Design.Seesaw) continue;
            var mass = f.P1 * Design.PlankWidth * Design.PlankThick * Design.PlankDensity;
            var inertia = mass * (f.P1 * f.P1 + Design.PlankThick * Design.PlankThick) / 12;
            board = new()
            {
                Shape = Design.PlankShape(f), X = new(f.X, f.P2, f.Z), Rot = yaw, Yaw = yaw, Dynamic = true, Hinged = true, Mass = mass,
                LocalI = M.Diagonal(0, 0, inertia), LocalInv = M.Diagonal(0, 0, 1 / inertia)
            };
            board.HingeAxis = M.From(yaw) * new V(0, 0, 1);
            board.Refresh();
            w.Movers.Add(board);
        }
        var list = new Body?[models.Count];
        for (var i = 0; i < models.Count; i++)
        {
            var m = models[i];
            if (!m.On) continue;
            var turn = Q.Axis(new(0, 1, 0), m.Yaw);
            var b = new Body
            {
                Shape = m.Shape, Dynamic = true, Mass = m.Mass, InvMass = 1 / m.Mass, LocalI = m.Inertia, LocalInv = m.Inertia.Inverse(),
                Rot = m.Lay ? turn * Q.Axis(new(1, 0, 0), Math.PI / 2) : turn
            };
            b.Refresh();
            double bottom = b.Support(new(0, -1, 0)).Y - b.Shape.Radius;
            b.X = new(m.X, height - bottom, m.Z);
            // 장치나 다른 물체와 겹치면 5 mm 넘게 떨어질 때까지 위로 올린다.
            for (var k = 0; k < 400 && w.Clearance(b, .02) < .005; k++) b.X.Y += .01;
            b.StartY = b.X.Y;
            w.Movers.Add(b);
            list[i] = b;
        }
        Apply(w);
        return (w, list, board);
    }

    [JSExport]
    public static void Reset()
    {
        (world, bodies, plank) = Build();
        frames.Clear(); cursor = 0; remainder = 0;
        frames.Add(Capture());
    }

    static Frame Capture()
    {
        var s = new double[bodies.Length * Stride + 2];
        for (var i = 0; i < bodies.Length; i++)
        {
            if (bodies[i] is not { } b) continue;
            double[] row = [b.X.X, b.X.Y, b.X.Z, b.Rot.X, b.Rot.Y, b.Rot.Z, b.Rot.W, b.Vel.X, b.Vel.Y, b.Vel.Z, b.Spin.X, b.Spin.Y, b.Spin.Z,
                b.FrameImpulse, b.TotalImpulse, b.PeakImpulse, b.MaxSpeed, b.StartY, b.HitTime, b.HitSpeed, b.HitDrop];
            row.CopyTo(s, i * Stride);
        }
        if (plank != null) { s[^2] = plank.Angle; s[^1] = V.Dot(plank.Spin, plank.HingeAxis); }
        return new() { Time = world.Time, Gravity = world.Gravity, State = s, Warm = world.Cache[..world.Cached] };
    }

    static void Restore(Frame f)
    {
        var s = f.State;
        for (var i = 0; i < bodies.Length; i++)
        {
            if (bodies[i] is not { } b) continue;
            var k = i * Stride;
            b.X = new(s[k], s[k + 1], s[k + 2]); b.Rot = new(s[k + 3], s[k + 4], s[k + 5], s[k + 6]);
            b.Vel = new(s[k + 7], s[k + 8], s[k + 9]); b.Spin = new(s[k + 10], s[k + 11], s[k + 12]);
            b.FrameImpulse = s[k + 13]; b.TotalImpulse = s[k + 14]; b.PeakImpulse = s[k + 15]; b.MaxSpeed = s[k + 16];
            b.StartY = s[k + 17]; b.HitTime = s[k + 18]; b.HitSpeed = s[k + 19]; b.HitDrop = s[k + 20];
            b.Refresh();
        }
        if (plank != null)
        {
            plank.Angle = s[^2]; plank.Spin = plank.HingeAxis * s[^1];
            plank.Rot = plank.Yaw * Q.Axis(new(0, 0, 1), plank.Angle);
            plank.Refresh();
        }
        world.Time = f.Time; world.Gravity = f.Gravity;
        if (world.Cache.Length < f.Warm.Length) world.Cache = new Warm[f.Warm.Length * 2];
        f.Warm.CopyTo(world.Cache, 0); world.Cached = f.Warm.Length;
    }

    static void Simulate()
    {
        foreach (var m in world.Movers) m.FrameImpulse = 0;
        world.Step(); world.Step();
        foreach (var m in world.Movers) m.PeakImpulse = Math.Max(m.PeakImpulse, m.FrameImpulse);
    }

    /// <summary>기록 간격(1/120초) 단위로 n번 진행한다. 과거에서 진행하면 이후 기록은 새 결과로 바뀐다.</summary>
    [JSExport]
    public static int Step(int n)
    {
        if (cursor < frames.Count - 1) frames.RemoveRange(cursor + 1, frames.Count - cursor - 1);
        Apply(world);
        var done = 0;
        for (; done < n && frames.Count < Limit + 1; done++)
        {
            Simulate();
            frames.Add(Capture());
        }
        cursor = frames.Count - 1;
        return done;
    }

    /// <summary>실제 경과 시간(배속 적용)만큼 진행한다. 한 번에 너무 많이 계산하지 않는다.</summary>
    [JSExport]
    public static int Advance(double seconds)
    {
        remainder += seconds;
        var n = (int)(remainder / FrameTime);
        remainder -= n * FrameTime;
        return n > 0 ? Step(Math.Min(n, 10)) : 0;
    }

    [JSExport]
    public static void Seek(int frame)
    {
        cursor = Math.Clamp(frame, 0, frames.Count - 1);
        remainder = 0;
        Restore(frames[cursor]);
    }

    /// <summary>[시각, 현재 프레임, 전체 프레임, 한도, 중력, 기준 프레임 수, 시소 각도(°)]</summary>
    [JSExport]
    public static double[] Info() => [world.Time, cursor, frames.Count, Limit, world.Gravity, pinned.Length, (plank?.Angle ?? 0) * 180 / Math.PI];

    /// <summary>GLB 원점 기준 자세(물체마다 표시 여부, 위치 3, 회전 4) 뒤에 시소 각도를 붙인다.</summary>
    static double[] Poses(Frame from, Frame to, double t)
    {
        var o = new double[models.Count * 8 + 1];
        for (var i = 0; i < models.Count; i++)
        {
            int k = i * Stride, j = i * 8;
            double[] a = from.State, b = to.State;
            if (a[k + 6] == 0 && a[k + 3] == 0 && a[k + 4] == 0 && a[k + 5] == 0) continue;
            var sign = a[k + 3] * b[k + 3] + a[k + 4] * b[k + 4] + a[k + 5] * b[k + 5] + a[k + 6] * b[k + 6] < 0 ? -1 : 1;
            double Mix(int n, int s = 1) => a[k + n] * (1 - t) + s * b[k + n] * t;
            var q = new Q(Mix(3, sign), Mix(4, sign), Mix(5, sign), Mix(6, sign)).Unit();
            var p = new V(Mix(0), Mix(1), Mix(2)) - M.From(q) * models[i].Center;
            double[] row = [1, p.X, p.Y, p.Z, q.X, q.Y, q.Z, q.W];
            row.CopyTo(o, j);
        }
        o[^1] = from.State[^2] * (1 - t) + to.State[^2] * t;
        return o;
    }

    /// <summary>재생 중에는 기록 두 개 사이를 보간해 느린 화면도 매끄럽게 보인다.</summary>
    [JSExport]
    public static double[] Pose() => Poses(frames[Math.Max(0, cursor - 1)], frames[cursor], remainder > 0 ? remainder / FrameTime : 1);

    [JSExport] public static void Hold() => remainder = 0;

    [JSExport]
    public static double[] PinnedPose()
    {
        if (pinned.Length == 0) return [];
        var f = pinned[Math.Min(cursor, pinned.Length - 1)];
        return Poses(f, f, 1);
    }

    /// <summary>현재 물체별 [속력, 운동에너지, 충격량, 높이, 누적 충격량, 최대 충격량, 최고 속력, 첫 충돌 시각, 이론 시각, 충돌 속력, 낙하 거리, 속도 3]</summary>
    [JSExport]
    public static double[] Table()
    {
        var o = new double[models.Count * 14];
        for (var i = 0; i < models.Count; i++)
        {
            if (bodies[i] is not { } b) continue;
            double[] row = [b.Vel.Length, b.Kinetic, b.FrameImpulse, b.X.Y, b.TotalImpulse, b.PeakImpulse, b.MaxSpeed, b.HitTime,
                Theory(b, world.Gravity), b.HitSpeed, b.HitDrop, b.Vel.X, b.Vel.Y, b.Vel.Z];
            row.CopyTo(o, i * 14);
        }
        return o;
    }

    static double Theory(Body b, double g) => g > 0 && !double.IsNaN(b.HitDrop) ? Math.Sqrt(2 * Math.Max(0, b.HitDrop) / g) : double.NaN;

    static double[] Series(IReadOnlyList<Frame> source, int from)
    {
        int n = models.Count, width = 1 + n * Metrics, count = Math.Max(0, source.Count - from);
        var o = new double[count * width];
        for (var r = 0; r < count; r++)
        {
            var f = source[from + r];
            o[r * width] = f.Time;
            for (var i = 0; i < n; i++)
            {
                var k = i * Stride; var s = f.State;
                V v = new(s[k + 7], s[k + 8], s[k + 9]), w = new(s[k + 10], s[k + 11], s[k + 12]);
                var local = M.From(new(s[k + 3], s[k + 4], s[k + 5], s[k + 6])).Back(w);
                double[] row = [v.Length, .5 * models[i].Mass * V.Dot(v, v) + .5 * V.Dot(local, models[i].Inertia * local), s[k + 13], s[k + 1], s[k + 14]];
                row.CopyTo(o, r * width + 1 + i * Metrics);
            }
        }
        return o;
    }

    /// <summary>그래프 자료. 프레임마다 시각과 물체별 지표 다섯 개를 한 버퍼로 넘긴다.</summary>
    [JSExport] public static double[] Rows(int from) => Series(frames, from);
    [JSExport] public static double[] PinnedRows() => Series(pinned, 0);
    [JSExport] public static void Pin() => pinned = [.. frames];
    [JSExport] public static void Unpin() => pinned = [];

    /// <summary>현재 배치를 다른 중력에서 첫 충돌까지 따로 계산한다. 물체마다 [시각, 이론, 충돌 속력].</summary>
    [JSExport]
    public static double[] Compare(double g)
    {
        var (w, list, _) = Build();
        w.Gravity = g;
        for (var i = 0; i < 2400 && list.Any(b => b != null && double.IsNaN(b.HitTime)); i++) w.Step();
        return [.. list.SelectMany(b => b == null ? [double.NaN, double.NaN, double.NaN] : (double[])[b.HitTime, Theory(b, g), b.HitSpeed])];
    }

    [JSExport]
    public static string Csv()
    {
        var text = new StringBuilder("시각(s),중력(m/s²)");
        var on = Enumerable.Range(0, models.Count).Where(i => bodies[i] != null).ToArray();
        foreach (var i in on) text.Append(CultureInfo.InvariantCulture, $",{models[i].Name} 속력(m/s),{models[i].Name} 운동에너지(J),{models[i].Name} 충격량(N·s),{models[i].Name} 중심 높이(m),{models[i].Name} 누적 충격량(N·s)");
        text.Append('\n');
        var rows = Rows(0);
        var width = 1 + models.Count * Metrics;
        for (var r = 0; r < frames.Count; r++)
        {
            text.Append(CultureInfo.InvariantCulture, $"{rows[r * width]:F5},{frames[r].Gravity}");
            foreach (var i in on) for (var m = 0; m < Metrics; m++) text.Append(CultureInfo.InvariantCulture, $",{rows[r * width + 1 + i * Metrics + m]:G7}");
            text.Append('\n');
        }
        return text.ToString();
    }
}
